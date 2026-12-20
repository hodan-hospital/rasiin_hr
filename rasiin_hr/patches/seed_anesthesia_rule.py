"""Commission rule for Dr Saddam (anesthesia): 20% after 25% of what patients paid for the
radiology work the anesthesia team took part in (Anesthesia Report, Paid Amount column)."""

import frappe

TITLE = "Anesthesia - Dr Saddam 20% after 25%"
EMPLOYEE = "HR-EMP-00454"


def execute():
	if frappe.db.exists("Doctor Commission Rule", {"title": TITLE}):
		return
	if not frappe.db.exists("Report", "Anesthesia Report") or not frappe.db.exists("Employee", EMPLOYEE):
		return
	frappe.reload_doc("rasiin_hr", "doctype", "doctor_commission_rule")
	doc = frappe.new_doc("Doctor Commission Rule")
	doc.update(
		{
			"title": TITLE,
			"enabled": 1,
			"employee": EMPLOYEE,
			"source_type": "Report",
			"report": "Anesthesia Report",
			"aggregate": "Sum of Column",
			"value_column": "Paid Amount",
			"deduction_percent": 25,
			"rate_percent": 20,
			"notes": (
				"Radiology records the anesthesia team ticked (Anesthesia box), at the paid amount of their "
				"invoice line. Taken from the Anesthesia Report."
			),
		}
	)
	doc.insert(ignore_permissions=True)
