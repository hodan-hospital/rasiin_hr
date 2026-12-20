import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt


class DoctorCommissionRule(Document):
	def validate(self):
		if self.source_type != "Shift Consultation Fees":
			self.from_time = self.to_time = None  # a Time field otherwise fills itself with "now"
		if self.source_type == "Shared Doctor":
			self.validate_shares()
		else:
			self.shares = None

	def validate_shares(self):
		"""A sharing rule divides one shared doctor record between the people behind it."""
		try:
			shares = frappe.parse_json(self.shares or "[]") or []
		except Exception:
			shares = []
		shares = [
			{"employee": s.get("employee"), "percent": flt(s.get("percent"))}
			for s in shares
			if s.get("employee") and flt(s.get("percent")) > 0
		]
		if len(shares) < 2:
			frappe.throw(_("A sharing rule needs at least two people, each with a share above zero."))
		seen = set()
		for share in shares:
			if share["employee"] in seen:
				frappe.throw(_("{0} is listed twice.").format(share["employee"]))
			seen.add(share["employee"])
			if not frappe.db.exists("Employee", share["employee"]):
				frappe.throw(_("Employee {0} does not exist.").format(share["employee"]))
		total = sum(share["percent"] for share in shares)
		if abs(total - 100) > 0.005:
			frappe.throw(_("The shares add up to {0}%, they must add up to 100%.").format(f"{total:g}"))
		self.shares = frappe.as_json(shares, indent=None)
		self.employee = shares[0]["employee"]  # the first person stands for the rule
