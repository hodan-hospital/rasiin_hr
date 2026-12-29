# Copyright (c) 2026, Rasiin Tech and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt, getdate, now_datetime, strip_html, time_diff_in_seconds

# column in "Hr assigment TABLE" -> Leave Type
LEAVE_TYPES = {
	"annual_leave": "Annual Leave",
	"sick_leave": "Sick Leave",
	"marriage_leave": "Mariage Leave",
	"maternity_leave": "Maternity Leave",
}

MAX_ERRORS_SHOWN = 20
# more employees than this: the allocations are created by a background job (about 0.15s per employee;
# the whole staff takes over a minute, too close to the 2 minute limit of a web request)
BACKGROUND_ABOVE = 100
BACKGROUND_CANCEL_ABOVE = 300
# a job that has not reported for this long is taken as dead: retry and cancel are allowed again
STALE_AFTER_SECONDS = 3600


class Hrassignment(Document):
	def validate(self):
		if self.from_date and self.to_date and getdate(self.from_date) >= getdate(self.to_date):
			frappe.throw(_("To Date must be after From Date"))
		if not self.allocation_name:
			self.allocation_name = _("Leave Allocation {0}").format(self.fiscal_year or getdate(self.from_date).year)
		self.remove_maternity_for_male_staff()
		self.validate_rows()
		self.total_employees = len(self.hr)
		if self.docstatus == 0:
			self.status = "Draft"

	def remove_maternity_for_male_staff(self):
		"""Maternity Leave is for female staff only: a male employee's days are set to 0, whatever was entered."""
		employees = [row.employee for row in self.hr if row.employee and flt(row.maternity_leave)]
		if not employees:
			return
		male = set(frappe.get_all("Employee", filters={"name": ("in", employees), "gender": "Male"}, pluck="name"))
		for row in self.hr:
			if row.employee in male:
				row.maternity_leave = 0

	def validate_rows(self):
		"""Problems that would stop a leave allocation later are refused here, while the rows can still be edited."""
		limits = dict(
			frappe.get_all(
				"Leave Type",
				filters={"name": ("in", list(LEAVE_TYPES.values()))},
				fields=["name", "max_leaves_allowed"],
				as_list=True,
			)
		)
		missing = [lt for lt in LEAVE_TYPES.values() if lt not in limits]
		if missing:
			frappe.throw(_("Leave Type not found: {0}").format(", ".join(missing)))

		seen, errors = {}, []
		for row in self.hr:
			if row.employee in seen:
				errors.append(_("Row {0}: {1} is already in row {2}").format(row.idx, row.employee, seen[row.employee]))
				continue
			seen[row.employee] = row.idx
			for fieldname, leave_type in LEAVE_TYPES.items():
				days = flt(row.get(fieldname))
				limit = flt(limits.get(leave_type))
				if days < 0:
					errors.append(_("Row {0}: {1} cannot be negative").format(row.idx, leave_type))
				elif limit and days > limit:
					errors.append(
						_("Row {0}: {1} is {2} days, the leave type allows at most {3}").format(
							row.idx, leave_type, flt(days, 2), flt(limit, 2)
						)
					)
		if errors:
			frappe.throw("<br>".join(shorten(errors)), title=_("Check the employee rows"))

	def before_submit(self):
		if not self.hr:
			frappe.throw(_("Add at least one employee before submitting"))

	def on_submit(self):
		if len(self.hr) > BACKGROUND_ABOVE:
			self.queue_allocations()
			return

		created, skipped, errors = self.create_leave_allocations()
		if errors:
			frappe.throw(
				"<br>".join(shorten(errors)),
				title=_("Leave allocations could not be created; nothing was saved"),
			)
		self.finish(created, skipped)
		frappe.msgprint(result_message(created, skipped), title=_("Leave Allocation"), indicator="green")

	def before_cancel(self):
		if self.job_is_running():
			frappe.throw(_("The leave allocations are still being created. Cancel when that has finished."))

	def on_cancel(self):
		self.cancel_leave_allocations()
		self.db_set("status", "Cancelled")

	def job_is_running(self):
		return (
			self.status in ("Queued", "In Progress")
			and time_diff_in_seconds(now_datetime(), self.modified) < STALE_AFTER_SECONDS
		)

	def queue_allocations(self):
		self.db_set({"status": "Queued", "error_log": ""}, notify=True)
		frappe.enqueue(
			run_allocation_job,
			queue="long",
			timeout=3600,
			enqueue_after_commit=True,
			hr_assignment=self.name,
		)
		frappe.msgprint(
			_("The leave allocations for {0} employees are being created in the background. You will get a notification when it is done.").format(
				len(self.hr)
			),
			title=_("Leave Allocation"),
			indicator="blue",
		)

	@frappe.whitelist()
	def retry(self):
		"""Create what is still missing, after a failed run. Employees who already have the leave are skipped."""
		self.check_permission("submit")
		if self.docstatus != 1:
			frappe.throw(_("Only a submitted document can create leave allocations"))
		if self.status == "Completed" or self.job_is_running():
			frappe.throw(_("Nothing to retry"))
		self.queue_allocations()

	def finish(self, created, skipped):
		self.db_set(
			{"status": "Completed", "allocations_created": created, "allocations_skipped": skipped, "error_log": ""},
			notify=True,
		)

	def allocation_marker(self):
		"""Stored in Leave Allocation.description so the allocations made by
		this document can be found again on cancel."""
		return "Hr assignment: {0}".format(self.name)

	def create_leave_allocations(self, progress=False):
		"""One submitted Leave Allocation per employee per leave type with days above zero.

		An employee who already has a submitted allocation of that leave type
		overlapping the period is skipped. Returns (created, skipped, errors);
		with errors the caller undoes everything, so nothing is half done."""
		already_allocated = {
			tuple(r)
			for r in frappe.get_all(
				"Leave Allocation",
				filters={
					"docstatus": 1,
					"leave_type": ("in", list(LEAVE_TYPES.values())),
					"from_date": ("<=", self.to_date),
					"to_date": (">=", self.from_date),
				},
				fields=["employee", "leave_type"],
				as_list=True,
			)
		}

		created, skipped, errors = 0, 0, []
		total = len(self.hr)

		for row in self.hr:
			if progress and (row.idx % 10 == 0 or row.idx == total):
				frappe.publish_progress(
					row.idx * 100 / total,
					title=_("Creating leave allocations"),
					doctype=self.doctype,
					docname=self.name,
					description=_("{0} of {1} employees").format(row.idx, total),
				)
			if not row.employee:
				continue

			for fieldname, leave_type in LEAVE_TYPES.items():
				days = flt(row.get(fieldname))
				if days <= 0:
					continue

				if (row.employee, leave_type) in already_allocated:
					skipped += 1
					continue

				allocation = frappe.get_doc(
					{
						"doctype": "Leave Allocation",
						"employee": row.employee,
						"leave_type": leave_type,
						"from_date": self.from_date,
						"to_date": self.to_date,
						"new_leaves_allocated": days,
						"description": self.allocation_marker(),
					}
				)
				allocation.flags.ignore_permissions = True

				try:
					allocation.insert()
					allocation.submit()
				except frappe.ValidationError as e:
					frappe.clear_messages()
					errors.append(
						_("Row {0}: {1} ({2}), {3}: {4}").format(
							row.idx, row.employee_name or "", row.employee, leave_type, strip_html(str(e))
						)
					)
					continue

				already_allocated.add((row.employee, leave_type))
				created += 1

		return created, skipped, errors

	def cancel_leave_allocations(self):
		names = frappe.get_all(
			"Leave Allocation",
			filters={"docstatus": 1, "description": self.allocation_marker()},
			pluck="name",
		)
		if not names:
			return

		if len(names) > BACKGROUND_CANCEL_ABOVE:
			# cancelling is slow (about 0.15s each), a big batch would time out the request
			frappe.enqueue(
				cancel_allocations,
				queue="long",
				timeout=3600,
				enqueue_after_commit=True,
				names=names,
				hr_assignment=self.name,
			)
			frappe.msgprint(
				_("{0} leave allocations are being cancelled in the background. Check Error Log if any remain.").format(len(names))
			)
		else:
			cancel_allocations(names)
			frappe.msgprint(_("{0} leave allocations cancelled.").format(len(names)))


def shorten(errors):
	shown = errors[:MAX_ERRORS_SHOWN]
	if len(errors) > MAX_ERRORS_SHOWN:
		shown.append(_("... and {0} more").format(len(errors) - MAX_ERRORS_SHOWN))
	return shown


def result_message(created, skipped):
	message = _("{0} leave allocations created.").format(created)
	if skipped:
		message += " " + _("{0} skipped because the employee already has that leave type for this period.").format(skipped)
	return message


def run_allocation_job(hr_assignment):
	"""Background job of a big Hr assignment. All or nothing: one error undoes every allocation of this run."""
	doc = frappe.get_doc("Hr assignment", hr_assignment)
	if doc.docstatus != 1 or doc.status == "Completed":
		return

	doc.db_set("status", "In Progress", notify=True)
	frappe.db.commit()

	try:
		created, skipped, errors = doc.create_leave_allocations(progress=True)
	except Exception:
		frappe.db.rollback()
		frappe.log_error(title="Hr assignment {0}: creating leave allocations failed".format(hr_assignment))
		errors = [_("Unexpected error. The details are in Error Log.")]

	if errors:
		frappe.db.rollback()
		doc.db_set({"status": "Failed", "error_log": "\n".join(errors[:200])}, notify=True)
		subject = _("Hr assignment {0}: leave allocations failed, nothing was created").format(hr_assignment)
	else:
		doc.finish(created, skipped)
		subject = _("Hr assignment {0}: {1}").format(hr_assignment, result_message(created, skipped))

	notify_user(doc, subject)
	frappe.db.commit()


def notify_user(doc, subject):
	user = frappe.session.user if frappe.session.user not in ("Guest", None) else doc.modified_by
	try:
		frappe.get_doc(
			{
				"doctype": "Notification Log",
				"for_user": user,
				"type": "Alert",
				"subject": subject,
				"document_type": doc.doctype,
				"document_name": doc.name,
			}
		).insert(ignore_permissions=True)
	except Exception:
		frappe.log_error(title="Hr assignment {0}: notification failed".format(doc.name))


def cancel_allocations(names, hr_assignment=None):
	try:
		for name in names:
			allocation = frappe.get_doc("Leave Allocation", name)
			if allocation.docstatus != 1:
				continue
			allocation.flags.ignore_permissions = True
			allocation.cancel()
	except Exception:
		if hr_assignment:
			# background job: undo the partial work and leave a trace
			frappe.db.rollback()
			frappe.log_error(title="Hr assignment {0}: cancelling leave allocations failed".format(hr_assignment))
		raise
