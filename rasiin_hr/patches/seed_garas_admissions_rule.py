"""Commission rule for Dr Garas on the patients he admitted: 10% after 25% of what they paid
(Garas Admissions Report, Paid Amount column). Separate from his ER Trauma rule."""

import frappe

TITLE = "Admissions - Dr Garas 10% after 25%"
EMPLOYEE = "HR-EMP-00635"


def execute():
	if frappe.db.exists("Doctor Commission Rule", {"title": TITLE}):
		return
	if not frappe.db.exists("Report", "Garas Admissions Report") or not frappe.db.exists("Employee", EMPLOYEE):
		return
	frappe.reload_doc("rasiin_hr", "doctype", "doctor_commission_rule")
	doc = frappe.new_doc("Doctor Commission Rule")
	doc.update(
		{
			"title": TITLE,
			"enabled": 1,
			"employee": EMPLOYEE,
			"source_type": "Report",
			"report": "Garas Admissions Report",
			"aggregate": "Sum of Column",
			"value_column": "Paid Amount",
			"deduction_percent": 25,
			"rate_percent": 10,
			"notes": (
				"Patients admitted from Dr Garas's user, every item group except Drug and Oxygen, invoices "
				"without a Sales Partner (no ambulance agent). Taken from the Garas Admissions Report."
			),
		}
	)
	doc.insert(ignore_permissions=True)
