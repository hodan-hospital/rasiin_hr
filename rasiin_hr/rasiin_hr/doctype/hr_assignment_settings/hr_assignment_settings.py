# Copyright (c) 2026, Rasiin Tech and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, flt

ANNUAL_LEAVE = "Annual Leave"


class HrAssignmentSettings(Document):
	def validate(self):
		if not 1 <= cint(self.joining_month_cutoff_day) <= 31:
			frappe.throw(_("The joining month day must be between 1 and 31"))

	def on_update(self):
		self.apply_carry_forward_to_leave_type()

	def apply_carry_forward_to_leave_type(self):
		"""HRMS takes the limit and the expiry of carried days from the Leave Type, so they are written there.
		Switching carry forward off here changes nothing on the Leave Type: the allocations simply stop asking for it."""
		if not self.carry_forward_annual:
			return
		leave_type = frappe.get_doc("Leave Type", ANNUAL_LEAVE)
		values = {
			"is_carry_forward": 1,
			"maximum_carry_forwarded_leaves": flt(self.max_carry_forward_days),
			"expire_carry_forwarded_leaves_after_days": cint(self.carry_forward_expire_days),
		}
		if all(flt(leave_type.get(k)) == flt(v) for k, v in values.items()):
			return
		leave_type.update(values)
		leave_type.flags.ignore_permissions = True
		leave_type.save()
