"""Doctor Commission Sheet

Replaces the monthly "Doctor Commission <month>.xlsx" upload.

Section 1 (doctor_commissions) is a copy of the Doctors Net Commission report.
Section 2 (other_commissions) is filled from Doctor Commission Rule records
(stand-alone reports, item group sales, fixed amounts) plus any rows HR adds.

Every row in both sections keeps the system amount untouched and carries its own
adjustment. On approval one Additional Salary per employee is created with the
combined final amount; the normal Payroll Entry then builds the salary slips.
"""

from collections import defaultdict

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, cstr, flt, getdate, now_datetime

FETCH_TIMEOUT = 30 * 60
REFERENCE_DOCTYPE = "Doctor Commission Sheet"


class DoctorCommissionSheet(Document):
	def validate(self):
		if getdate(self.from_date) > getdate(self.to_date):
			frappe.throw(_("From Date cannot be after To Date"))
		self.set_missing_employees()
		self.calculate_totals()

	def before_submit(self):
		self.validate_ready_for_approval()

	def on_submit(self):
		self.remember_employee_links()
		self.create_additional_salaries()

	def on_cancel(self):
		self.ignore_linked_doctypes = ("Additional Salary",)
		self.cancel_additional_salaries()

	# ------------------------------------------------------------------ totals

	def set_missing_employees(self):
		for row in self.doctor_commissions:
			if row.practitioner and not row.employee:
				row.employee = frappe.db.get_value(
					"Healthcare Practitioner", row.practitioner, "employee_commisison"
				)
		for row in self.doctor_commissions:
			clean_split(row)
		for row in list(self.doctor_commissions) + list(self.other_commissions):
			row.employee_name = (
				frappe.db.get_value("Employee", row.employee, "employee_name") if row.employee else None
			)

	def calculate_totals(self):
		sections = (("doctors", self.doctor_commissions), ("other", self.other_commissions))
		self.total_system_amount = self.total_adjustment = self.grand_total = 0
		for prefix, rows in sections:
			system = adjustment = final = 0
			for row in rows:
				set_row_amounts(row)
				system += row.system_amount
				adjustment += row.adjustment
				final += row.final_amount
			self.set(prefix + "_system_total", flt(system, 2))
			self.set(prefix + "_adjustment_total", flt(adjustment, 2))
			self.set(prefix + "_final_total", flt(final, 2))
			self.total_system_amount += flt(system, 2)
			self.total_adjustment += flt(adjustment, 2)
			self.grand_total += flt(final, 2)
		self.total_system_amount = flt(self.total_system_amount, 2)
		self.total_adjustment = flt(self.total_adjustment, 2)
		self.grand_total = flt(self.grand_total, 2)

	def get_payable_per_employee(self):
		"""Combined final amount per employee across both sections."""
		payable = defaultdict(float)
		for row in list(self.doctor_commissions) + list(self.other_commissions):
			for employee, _percent, amount in get_row_shares(row):
				if employee:
					payable[employee] += amount
		return {employee: flt(amount, 2) for employee, amount in payable.items()}

	# ---------------------------------------------------------------- approval

	def validate_ready_for_approval(self):
		problems = self.get_problems()
		if problems:
			frappe.throw("<br>".join(problems), title=_("Cannot approve yet"))

	def get_problems(self):
		"""Everything that stops this sheet from being approved, as plain sentences."""
		if self.fetch_status == "Fetching":
			return [_("Figures are still being fetched. Please wait for it to finish.")]
		if self.fetch_status != "Fetched":
			return [_("Fetch the figures before approving this sheet.")]

		problems = []
		for label, rows in (
			(_("Doctors"), self.doctor_commissions),
			(_("Other Commissions"), self.other_commissions),
		):
			for row in rows:
				if flt(row.final_amount) and not row.employee:
					who = row.get("practitioner") or row.get("source") or ""
					problems.append(
						_("{0} row {1} ({2}): choose the employee to pay, or set the amount to zero.").format(
							label, row.idx, who
						)
					)

		payable = self.get_payable_per_employee()
		for employee, amount in payable.items():
			if amount < 0:
				problems.append(
					_("{0}: total payable is negative ({1}).").format(employee_label(employee), amount)
				)
			elif amount > 0 and not frappe.db.exists("Salary Structure Assignment", {"employee": employee}):
				problems.append(_("{0}: no Salary Structure is assigned.").format(employee_label(employee)))

		if not any(amount > 0 for amount in payable.values()):
			problems.append(_("There is nothing to pay on this sheet."))

		overlapping = frappe.db.sql(
			"""select name from `tabDoctor Commission Sheet`
			where docstatus = 1 and name != %s and company = %s and salary_component = %s
				and from_date <= %s and to_date >= %s""",
			(self.name, self.company, self.salary_component, self.to_date, self.from_date),
		)
		if overlapping:
			problems.append(
				_("Sheet {0} is already approved for an overlapping period.").format(overlapping[0][0])
			)

		return problems

	def remember_employee_links(self):
		"""Save an employee HR picked for a doctor, so next month it comes pre-filled."""
		for row in self.doctor_commissions:
			if row.practitioner and row.employee:
				if not frappe.db.get_value("Healthcare Practitioner", row.practitioner, "employee_commisison"):
					frappe.db.set_value(
						"Healthcare Practitioner",
						row.practitioner,
						"employee_commisison",
						row.employee,
						update_modified=False,
					)

	def create_additional_salaries(self):
		for employee, amount in sorted(self.get_payable_per_employee().items()):
			if amount <= 0:
				continue
			additional_salary = frappe.new_doc("Additional Salary")
			additional_salary.update(
				{
					"employee": employee,
					"company": self.company,
					"salary_component": self.salary_component,
					"amount": amount,
					"payroll_date": self.posting_date,
					"overwrite_salary_structure_amount": 1,
					"ref_doctype": REFERENCE_DOCTYPE,
					"ref_docname": self.name,
				}
			)
			try:
				additional_salary.insert(ignore_permissions=True)
				additional_salary.submit()
			except frappe.ValidationError:
				frappe.msgprint(_("Could not create the commission for {0}.").format(employee_label(employee)))
				raise

	def get_additional_salaries(self, docstatus=1):
		return frappe.get_all(
			"Additional Salary",
			filters={"ref_doctype": REFERENCE_DOCTYPE, "ref_docname": self.name, "docstatus": docstatus},
			pluck="name",
		)

	def cancel_additional_salaries(self):
		names = self.get_additional_salaries()
		if not names:
			return
		used = frappe.db.sql(
			"""select distinct sd.parent from `tabSalary Detail` sd
			inner join `tabSalary Slip` ss on ss.name = sd.parent
			where sd.additional_salary in %s and ss.docstatus < 2""",
			(names,),
		)
		if used:
			frappe.throw(
				_(
					"Salary slips already include this commission ({0} and possibly more). "
					"Cancel or delete those salary slips first."
				).format(used[0][0])
			)
		for name in names:
			doc = frappe.get_doc("Additional Salary", name)
			doc.flags.ignore_permissions = True
			doc.cancel()

	# ------------------------------------------------------------------- fetch

	@frappe.whitelist()
	def fetch_figures(self):
		"""Queue the (slow) report run that fills both sections."""
		self.check_permission("write")
		if self.docstatus != 0:
			frappe.throw(_("Only a draft sheet can be refreshed."))
		if self.is_new():
			frappe.throw(_("Save the sheet first."))
		self.db_set({"fetch_status": "Fetching", "fetch_error": None, "fetch_job": None}, update_modified=False)
		frappe.db.commit()
		job = frappe.enqueue(
			"rasiin_hr.rasiin_hr.doctype.doctor_commission_sheet.doctor_commission_sheet.run_fetch",
			queue="long",
			timeout=FETCH_TIMEOUT,
			sheet=self.name,
		)
		if job:
			self.db_set("fetch_job", job.id, update_modified=False)
		return "queued"

	@frappe.whitelist()
	def fetch_progress(self):
		"""Called while the form waits; notices a background job that died without reporting."""
		status = frappe.db.get_value("Doctor Commission Sheet", self.name, "fetch_status")
		if status != "Fetching" or not self.fetch_job:
			return status
		from rq.exceptions import NoSuchJobError
		from rq.job import Job

		from frappe.utils.background_jobs import get_redis_conn

		try:
			job_status = Job.fetch(self.fetch_job, connection=get_redis_conn()).get_status(refresh=True)
		except NoSuchJobError:
			job_status = "missing"
		if job_status in ("failed", "stopped", "canceled", "missing"):
			# the job may have finished between the two reads
			status = frappe.db.get_value("Doctor Commission Sheet", self.name, "fetch_status")
			if status == "Fetching":
				frappe.db.set_value(
					"Doctor Commission Sheet",
					self.name,
					{
						"fetch_status": status_after_failed_fetch(self.name),
						"fetch_error": _("The background job stopped before finishing ({0}). Press Fetch Figures again.").format(job_status),
					},
					update_modified=False,
				)
				status = "Failed"
		return status

	@frappe.whitelist()
	def copy_adjustments_from_last_sheet(self):
		"""Bring forward last period's adjustments: fixed amounts, +/- amounts and manual rows."""
		self.check_permission("write")
		if self.docstatus != 0:
			frappe.throw(_("Only a draft sheet can be changed."))
		previous_name = frappe.db.get_value(
			"Doctor Commission Sheet",
			{"docstatus": 1, "company": self.company, "to_date": ("<", self.from_date)},
			"name",
			order_by="to_date desc",
		)
		if not previous_name:
			frappe.throw(_("There is no earlier approved sheet to copy from."))
		previous = frappe.get_doc("Doctor Commission Sheet", previous_name)
		copied = 0

		current_doctors = {row.practitioner: row for row in self.doctor_commissions if row.practitioner}
		for old in previous.doctor_commissions:
			if not has_adjustment(old) or cint(old.get("excluded")):
				continue
			row = current_doctors.get(old.practitioner)
			if not row:
				row = self.append(
					"doctor_commissions",
					{"practitioner": old.practitioner, "employee": old.employee, "not_in_report": 1},
				)
			copy_adjustment(old, row)
			copied += 1

		current_rules = {row.rule: row for row in self.other_commissions if row.rule}
		for old in previous.other_commissions:
			if old.rule:
				row = current_rules.get(old.rule)
				if row and has_adjustment(old) and not cint(old.get("excluded")):
					copy_adjustment(old, row)
					copied += 1
			elif (flt(old.final_amount) or old.remark) and not cint(old.get("excluded")):
				row = self.append("other_commissions", {"employee": old.employee, "source": old.source})
				copy_adjustment(old, row)
				copied += 1

		self.save()
		return {"sheet": previous_name, "copied": copied}


# ---------------------------------------------------------------------- helpers


def set_row_amounts(row):
	row.system_amount = flt(row.system_amount, 2)
	if cint(row.get("excluded")):
		# removed for this period: stays visible, pays nothing
		row.final_amount = 0
		row.adjustment = flt(-row.system_amount, 2)
		return
	# One rule: once HR changes a row, its final amount holds until HR changes it again.
	# A refresh may move the system amount beside it; the final amount does not follow.
	# (A lock only protects the row from edits.)
	if cint(row.fixed_final):
		row.final_amount = flt(row.final_amount, 2)
		row.adjustment = flt(row.final_amount - row.system_amount, 2)
	else:
		row.adjustment = flt(row.adjustment, 2)
		row.final_amount = flt(row.system_amount + row.adjustment, 2)
	row.fixed_final = 1 if row.adjustment else 0
	if not row.fixed_final:
		row.prior_system_amount = 0


def note_changed_figure(row, old, new_system):
	"""Remember the figure an adjusted row was set against, so the page can warn HR."""
	if old and cint(old.fixed_final) and abs(flt(new_system) - flt(old.system_amount)) > 0.005:
		row["prior_system_amount"] = flt(old.get("prior_system_amount")) or flt(old.system_amount)


def parse_split(row):
	"""The people a shared doctor record is divided between: [{employee, percent}], or []."""
	raw = row.get("split")
	if not raw:
		return []
	try:
		shares = frappe.parse_json(raw)
	except Exception:
		return []
	return [s for s in shares or [] if s.get("employee") and flt(s.get("percent")) > 0]


def clean_split(row):
	shares = parse_split(row)
	if len(shares) < 2:
		row.split = None
		return
	seen = set()
	for share in shares:
		if share["employee"] in seen:
			frappe.throw(_("{0}: {1} is listed twice in the split.").format(row.practitioner, share["employee"]))
		seen.add(share["employee"])
		if not frappe.db.exists("Employee", share["employee"]):
			frappe.throw(_("{0}: employee {1} does not exist.").format(row.practitioner, share["employee"]))
	total = sum(flt(share["percent"]) for share in shares)
	if abs(total - 100) > 0.005:
		frappe.throw(_("{0}: the shares add up to {1}%, they must add up to 100%.").format(row.practitioner, f"{total:g}"))
	row.split = frappe.as_json(
		[{"employee": s["employee"], "percent": flt(s["percent"])} for s in shares], indent=None
	)
	row.employee = shares[0]["employee"]  # the first person stands for the row


def get_row_shares(row):
	"""[(employee, percent, amount)] for a row. Cents left over by rounding go to the first person,
	so the shares always add up to the row's final amount."""
	final = flt(row.final_amount, 2)
	shares = parse_split(row)
	if len(shares) < 2:
		return [(row.employee, 100.0, final)]
	out = [[s["employee"], flt(s["percent"]), flt(final * flt(s["percent"]) / 100, 2)] for s in shares]
	out[0][2] = flt(out[0][2] + final - sum(share[2] for share in out), 2)
	return [tuple(share) for share in out]


def last_split_for(practitioner, before_sheet):
	"""A shared doctor keeps the same split from one period to the next."""
	found = frappe.db.sql(
		"""select d.split from `tabDoctor Commission Sheet Doctor` d
		inner join `tabDoctor Commission Sheet` s on s.name = d.parent
		where d.practitioner = %s and s.name != %s and s.docstatus < 2 and ifnull(d.split, '') != ''
		order by s.to_date desc limit 1""",
		(practitioner, before_sheet),
	)
	return found[0][0] if found else None


def rule_split_for(practitioner, to_date):
	"""The normal shares of a shared doctor record, from the sharing rule in force at the
	end of the period. Returns the split as stored on a row, or None when there is no rule."""
	if not practitioner or not to_date:
		return None
	found = frappe.db.sql(
		"""select shares from `tabDoctor Commission Rule`
		where enabled = 1 and source_type = 'Shared Doctor' and practitioner = %s
			and (valid_from is null or valid_from <= %s) and (valid_to is null or valid_to >= %s)
		order by ifnull(valid_from, '1900-01-01') desc, modified desc limit 1""",
		(practitioner, to_date, to_date),
	)
	return same_split(found[0][0]) if found and found[0][0] else None


def same_split(raw):
	"""A split in one fixed form, so two of them can be compared."""
	shares = parse_split(frappe._dict(split=raw))
	if len(shares) < 2:
		return None
	return frappe.as_json([{"employee": s["employee"], "percent": flt(s["percent"])} for s in shares], indent=None)


def has_adjustment(row):
	return bool(cint(row.fixed_final) or flt(row.adjustment) or cint(row.get("excluded")))


def copy_adjustment(old, new):
	new.locked = 0
	# bring forward the difference, on top of this period's own figure
	new.fixed_final = 0
	new.adjustment = old.adjustment
	new.remark = old.remark


def status_after_failed_fetch(sheet):
	"""A failed refresh leaves the earlier figures in place, so the sheet stays usable."""
	fetched_before = frappe.db.get_value("Doctor Commission Sheet", sheet, "last_fetched_on")
	return "Fetched" if fetched_before else "Failed"


def employee_label(employee):
	name = frappe.db.get_value("Employee", employee, "employee_name")
	return f"{name} ({employee})" if name else employee


# ------------------------------------------------------------- background fetch


def run_fetch(sheet):
	try:
		doctor_rows = get_doctor_rows(sheet)
		other_rows = get_rule_rows(sheet)
		# the reports ran for minutes inside one snapshot; start a new one to see the sheet as it is now
		frappe.db.commit()
		doc = frappe.get_doc("Doctor Commission Sheet", sheet)
		if doc.docstatus != 0:
			return
		before = (flt(doc.total_system_amount), flt(doc.grand_total), bool(doc.last_fetched_on))
		merge_doctor_rows(doc, doctor_rows)
		merge_rule_rows(doc, other_rows)
		doc.fetch_status = "Fetched"
		doc.fetch_error = None
		doc.last_fetched_on = now_datetime()
		doc.flags.ignore_permissions = True
		doc.save()
		from rasiin_hr.rasiin_hr.doctype.doctor_commission_sheet_log.doctor_commission_sheet_log import add_log

		money = lambda value: frappe.utils.fmt_money(value, 2)  # noqa: E731
		add_log(
			sheet,
			_("Figures refreshed") if before[2] else _("Figures fetched"),
			_("System total {0}, total to pay {1}").format(money(doc.total_system_amount), money(doc.grand_total)),
			old=money(before[0]) if before[2] else "",
			new=money(doc.total_system_amount),
			section=_("Period"),
		)
		frappe.db.commit()
	except Exception:
		frappe.db.rollback()
		frappe.log_error(title=f"Doctor Commission Sheet {sheet}: fetch failed")
		frappe.db.set_value(
			"Doctor Commission Sheet",
			sheet,
			{"fetch_status": status_after_failed_fetch(sheet), "fetch_error": cstr(frappe.get_traceback())[-900:]},
			update_modified=False,
		)
		frappe.db.commit()
	finally:
		frappe.publish_realtime("doctor_commission_sheet_fetched", {"sheet": sheet}, after_commit=False)


def get_doctor_rows(sheet):
	"""One row per active doctor, exactly as the Doctors Net Commission report totals it,
	plus the item group lines behind each total so the page can show the real rates."""
	from his.his.report.doctor_commission.doctor_commission import get_data
	from his.his.report.doctors_net_commission.doctors_net_commission import get_active_practitioners

	from_date, to_date, company = frappe.db.get_value(
		"Doctor Commission Sheet", sheet, ["from_date", "to_date", "company"]
	)
	lines = get_data(frappe._dict(from_date=cstr(from_date), to_date=cstr(to_date), company=company))
	active = get_active_practitioners({line.ref_practitioner for line in lines})

	doctors = {}
	for line in lines:
		if line.ref_practitioner not in active:
			continue
		doctor = doctors.setdefault(
			line.ref_practitioner, {"net_commission": 0.0, "net_sales": 0.0, "weighted": 0.0, "lines": []}
		)
		doctor["net_commission"] += flt(line.net_commission)
		doctor["net_sales"] += flt(line.net_sales)
		doctor["weighted"] += flt(line.commission_percent) * flt(line.net_sales)
		doctor["lines"].append(
			{
				"item_group": line.item_group,
				"gross_sales": flt(line.gross_sales, 2),
				"expense_percent": flt(line.expense_percent),
				"net_sales": flt(line.net_sales, 2),
				"commission_percent": flt(line.commission_percent),
				"net_commission": flt(line.net_commission, 2),
			}
		)

	return [
		frappe._dict(
			practitioner=practitioner,
			employee=active[practitioner].get("employee_commisison"),
			commission_percent=round(doctor["weighted"] / doctor["net_sales"] if doctor["net_sales"] else 0, 2),
			system_amount=round(doctor["net_commission"], 2),
			breakdown=frappe.as_json(
				sorted(doctor["lines"], key=lambda line: -line["net_commission"]), indent=None
			),
		)
		for practitioner, doctor in sorted(doctors.items())
	]


def merge_doctor_rows(doc, fetched):
	"""Replace system figures, keep whatever HR entered against each doctor."""
	existing = {row.practitioner: row for row in doc.doctor_commissions if row.practitioner}
	loose = [row for row in doc.doctor_commissions if not row.practitioner]
	merged = []
	seen = set()
	for new in fetched:
		seen.add(new.practitioner)
		old = existing.get(new.practitioner)
		row = old.as_dict(no_default_fields=True) if old else {}
		row.update(
			practitioner=new.practitioner,
			employee=(old.employee if old and old.employee else new.employee),
			commission_percent=new.commission_percent,
			system_amount=new.system_amount,
			breakdown=new.get("breakdown"),
			not_in_report=0,
		)
		note_changed_figure(row, old, new.system_amount)
		if not old:
			row["locked"] = 1  # doctors from the report start locked
		# a shared record takes its shares from the sharing rule, unless HR changed them
		# for this period; without a rule, the shares of the period before carry on
		normal = rule_split_for(new.practitioner, doc.to_date)
		if normal:
			if not cint(row.get("split_custom")) or same_split(row.get("split")) == normal:
				row["split"], row["split_custom"] = normal, 0
		else:
			row["split_custom"] = 0
			if not old:
				row["split"] = last_split_for(new.practitioner, doc.name)
		merged.append(row)
	# doctors HR adjusted that the report no longer lists stay, with a zero system amount
	for practitioner, old in existing.items():
		if practitioner not in seen and (has_adjustment(old) or old.remark):
			row = old.as_dict(no_default_fields=True)
			note_changed_figure(row, old, 0)
			row.update(system_amount=0, commission_percent=0, not_in_report=1, breakdown=None)
			merged.append(row)
	merged.extend(row.as_dict(no_default_fields=True) for row in loose)
	doc.set("doctor_commissions", [])
	for row in merged:
		row.pop("name", None)
		row.pop("idx", None)
		doc.append("doctor_commissions", row)


def merge_rule_rows(doc, fetched):
	existing = {row.rule: row for row in doc.other_commissions if row.rule}
	manual = [row.as_dict(no_default_fields=True) for row in doc.other_commissions if not row.rule]
	merged = []
	seen = set()
	for new in fetched:
		seen.add(new.rule)
		old = existing.get(new.rule)
		row = old.as_dict(no_default_fields=True) if old else {}
		note_changed_figure(row, old, new.system_amount)
		row.update(new)
		merged.append(row)
	# a rule that no longer applies keeps its row only if HR had touched it
	for rule, old in existing.items():
		if rule not in seen and (has_adjustment(old) or old.remark):
			row = old.as_dict(no_default_fields=True)
			note_changed_figure(row, old, 0)
			row.update(system_amount=0, base_amount=0, calculation=_("Rule no longer applies"))
			merged.append(row)
	merged.extend(manual)
	doc.set("other_commissions", [])
	for row in merged:
		row.pop("name", None)
		row.pop("idx", None)
		doc.append("other_commissions", row)


def get_rule_rows(sheet):
	from_date, to_date, company = frappe.db.get_value(
		"Doctor Commission Sheet", sheet, ["from_date", "to_date", "company"]
	)
	rules = frappe.get_all(
		"Doctor Commission Rule",
		filters={"enabled": 1},
		fields=["*"],
		order_by="title asc",
	)
	rows = []
	report_cache = {}
	for rule in rules:
		if rule.source_type == "Shared Doctor":
			continue  # divides a section 1 row, it is not a row of its own
		if rule.valid_from and getdate(rule.valid_from) > getdate(to_date):
			continue
		if rule.valid_to and getdate(rule.valid_to) < getdate(to_date):
			continue
		try:
			base, source = get_rule_base(rule, from_date, to_date, company, report_cache)
			amount, calculation = apply_rule(rule, base)
		except Exception as e:
			frappe.log_error(title=f"Doctor Commission Rule {rule.name} failed")
			base, source, amount = 0, rule.report or rule.item_group or rule.source_type, 0
			calculation = _("Could not be calculated: {0}").format(cstr(e)[:200])
		rows.append(
			frappe._dict(
				rule=rule.name,
				employee=rule.employee,
				source=source,
				base_amount=flt(base, 2),
				calculation=calculation,
				system_amount=flt(amount, 2),
			)
		)
	return rows


def get_rule_base(rule, from_date, to_date, company, report_cache):
	if rule.source_type == "Fixed Amount":
		return 0, _("Fixed amount")

	if rule.source_type == "Item Group Sales":
		base = frappe.db.sql(
			"""select coalesce(sum(sii.base_net_amount), 0)
			from `tabSales Invoice` si
			inner join `tabSales Invoice Item` sii on sii.parent = si.name
			where si.docstatus = 1 and si.company = %s
				and si.posting_date between %s and %s and sii.item_group = %s""",
			(company, from_date, to_date, rule.item_group),
		)[0][0]
		return flt(base), _("{0} sales").format(rule.item_group)

	if rule.source_type == "Shift Consultation Fees":
		tickets = get_shift_tickets(rule, from_date, to_date)
		return sum(t.paid_amount for t in tickets if t.counted), _("Shift consultations ({0} tickets)").format(
			len([t for t in tickets if t.counted])
		)

	if rule.report not in report_cache:
		report_cache[rule.report] = run_report(rule.report, from_date, to_date, company)
	rows = report_cache[rule.report]

	if rule.filter_column:
		# several words separated by commas; a row counts when the column contains any of
		# them, so differently typed titles ("ECHOCADIOGRAPHY ", "mbbs,mcs echo...") still match
		wanted = [word.strip().lower() for word in cstr(rule.filter_value).split(",") if word.strip()]
		rows = [
			row
			for row in rows
			if any(word in cstr(get_cell(row, rule.filter_column)).lower() for word in wanted)
		]

	if rule.aggregate == "Number of Rows":
		return len(rows), rule.report

	if not rule.value_column:
		frappe.throw(_("Amount Column is not set"))
	if rows and normalise(rule.value_column) not in rows[0]:
		frappe.throw(
			_("Report {0} has no column '{1}'. Columns: {2}").format(
				rule.report, rule.value_column, ", ".join(k for k in rows[0] if k)
			)
		)
	return sum(flt(get_cell(row, rule.value_column)) for row in rows), rule.report


def get_shift_tickets(rule, from_date, to_date):
	"""Paid consultation tickets of one doctor that fall in or near a shift, each marked
	counted or not with the reason.

	A ticket belongs to the day the patient is booked for, not the day it was printed: one
	taken in the evening for tomorrow morning has the evening's time on it but is seen in the
	daytime clinic, so the time written on the ticket alone is not enough."""
	from frappe.utils import get_time

	start, end = get_time(rule.from_time), get_time(rule.to_time)
	by_seen = cstr(rule.time_basis).startswith("Doctor saw")
	in_shift = lambda moment: bool(moment) and start <= moment.time() < end  # noqa: E731

	ques = frappe.db.sql(
		"""select name, patient, patient_name, date, creation from `tabQue`
		where practitioner = %s and date between %s and %s and status != 'Canceled'""",
		(rule.practitioner, from_date, to_date),
		as_dict=True,
	)
	if not ques:
		return []
	names = [q.name for q in ques]
	paid = defaultdict(float)
	for invoice in frappe.db.sql(
		"""select si.que_reference, si.paid_amount from `tabSales Invoice` si
		where si.que_reference in %s and si.docstatus = 1 and ifnull(si.is_return, 0) = 0
			and si.paid_amount > 0
			and not exists (select 1 from `tabSales Invoice` r
				where r.return_against = si.name and r.docstatus = 1 and r.is_return = 1)""",
		(names,),
		as_dict=True,
	):
		paid[invoice.que_reference] += flt(invoice.paid_amount)
	seen = {}
	for encounter in frappe.db.sql(
		"""select que, min(creation) as seen from `tabPatient Encounter`
		where practitioner = %s and docstatus < 2 and encounter_date between %s and %s
			and que in %s group by que""",
		(rule.practitioner, from_date, to_date, names),
		as_dict=True,
	):
		seen[encounter.que] = encounter.seen

	tickets = []
	for q in ques:
		if not paid.get(q.name):
			continue
		seen_at = seen.get(q.name)
		issued_in = in_shift(q.creation)
		seen_in = in_shift(seen_at) and seen_at.date() == q.date
		if not (issued_in or seen_in):
			continue
		if not seen_at:
			counted, reason = False, _("Not seen by the doctor")
		elif by_seen:
			counted = seen_in
			reason = "" if counted else _("Ticket taken in the shift but seen outside it")
		elif not issued_in:
			counted, reason = False, _("Ticket taken before the shift, seen in it")
		elif q.creation.date() != q.date:
			counted, reason = False, _("Ticket taken the evening before, seen the next day")
		elif seen_at.date() != q.date:
			counted, reason = False, _("Seen on another day")
		else:
			counted, reason = True, ""
		tickets.append(
			frappe._dict(
				que=q.name, patient=q.patient, patient_name=q.patient_name, date=q.date,
				issued=q.creation, seen=seen_at, paid_amount=paid[q.name], counted=counted, reason=reason,
			)
		)
	return sorted(tickets, key=lambda t: t.issued)


def apply_rule(rule, base):
	if rule.source_type == "Fixed Amount":
		return flt(rule.fixed_amount), _("Fixed amount")
	if rule.source_type == "Report" and rule.aggregate == "Number of Rows":
		amount = base * flt(rule.amount_per_row)
		return amount, f"{cint(base)} x {flt(rule.amount_per_row):,.2f} = {amount:,.2f}"

	steps = [f"{base:,.2f}"]
	amount = base
	if flt(rule.deduction_percent):
		amount = amount * (100 - flt(rule.deduction_percent)) / 100
		steps.append(f"- {flt(rule.deduction_percent):g}% = {amount:,.2f}")
	amount = amount * flt(rule.rate_percent) / 100
	steps.append(f"x {flt(rule.rate_percent):g}% = {amount:,.2f}")
	return amount, " ".join(steps)


def run_report(report_name, from_date, to_date, company):
	"""Run a Query or Script report and return rows as dicts keyed by lower-case column label."""
	report = frappe.get_doc("Report", report_name)
	filters = {"from_date": cstr(from_date), "to_date": cstr(to_date), "company": company}
	# any other filter the report offers (a status box, say) is left empty: no narrowing
	for extra in report.get("filters") or []:
		filters.setdefault(extra.fieldname, "")

	if report.report_type == "Query Report":
		columns, result = report.execute_query_report(filters)
	elif report.report_type == "Script Report":
		res = report.execute_script_report(filters)
		columns, result = res[0], res[1]
	else:
		frappe.throw(_("Report {0} is a {1}; only Query and Script reports can be used.").format(
			report_name, report.report_type
		))

	labels = []
	for column in columns or []:
		if isinstance(column, dict):
			labels.append((cstr(column.get("label") or column.get("fieldname")), column.get("fieldname")))
		else:
			labels.append((cstr(column).split(":")[0], None))

	rows = []
	for record in result or []:
		row = {}
		if isinstance(record, dict):
			for label, fieldname in labels:
				value = record.get(fieldname) if fieldname else record.get(label)
				row[normalise(label)] = value
				if fieldname:
					row.setdefault(normalise(fieldname), value)
		else:
			for (label, fieldname), value in zip(labels, record):
				row[normalise(label)] = value
		rows.append(row)
	return rows


def normalise(text):
	return " ".join(cstr(text).lower().replace("_", " ").split())


def get_cell(row, column, missing=""):
	return row.get(normalise(column), missing)
