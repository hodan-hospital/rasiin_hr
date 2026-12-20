# Change history of Commission Payroll: one record per change, written by the page and
# by the figure refresh. Nobody edits or deletes these through the desk.

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cstr


class DoctorCommissionSheetLog(Document):
	def on_trash(self):
		if not frappe.flags.in_uninstall and not frappe.flags.in_migrate:
			frappe.throw(_("Change history cannot be deleted."))


def add_log(sheet, action, subject="", old="", new="", section="", row=""):
	"""Never let the history stop the work it records."""
	try:
		frappe.get_doc(
			{
				"doctype": "Doctor Commission Sheet Log",
				"sheet": cstr(sheet),
				"section": cstr(section),
				"subject": cstr(subject)[:140],
				"action": cstr(action)[:140],
				"old_value": cstr(old),
				"new_value": cstr(new),
				"row": cstr(row),
			}
		).insert(ignore_permissions=True)
	except Exception:
		frappe.log_error(title="Commission Payroll: change history not written")
