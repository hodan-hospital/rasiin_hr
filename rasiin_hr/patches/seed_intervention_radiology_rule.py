"""Commission rule for the ultrasound doctor who does the Intervention Radiology procedures.

Reads the Paid Amount column of the Intervention Radiology Report, takes 25% off, then 20%.
Two doctors take turns every few months, so each has a rule with dates: when the duty changes,
put a "Valid to" date on the leaving doctor's rule and a "Valid from" date on the other's
(Commission Payroll > Commission rules).
"""

import frappe

RULES = [
	# the doctor on duty until the end of the 26-10-2026 to 25-11-2026 period
	{"title": "Intervention Radiology - Dr Osama 20% after 25%", "employee": "HR-EMP-00575", "valid_to": "2026-11-25"},
	# Dr Amr took over from the next period
	{"title": "Intervention Radiology - Dr Amr 20% after 25%", "employee": "HR-EMP-00487", "valid_from": "2026-11-26"},
]


def execute():
	if not frappe.db.exists("Report", "Intervention Radiology Report"):
		return
	frappe.reload_doc("rasiin_hr", "doctype", "doctor_commission_rule")
	for rule in RULES:
		if frappe.db.exists("Doctor Commission Rule", {"title": rule["title"]}):
			continue
		if not frappe.db.exists("Employee", rule["employee"]):
			continue
		doc = frappe.new_doc("Doctor Commission Rule")
		doc.update(
			{
				"enabled": 1,
				"source_type": "Report",
				"report": "Intervention Radiology Report",
				"aggregate": "Sum of Column",
				"value_column": "Paid Amount",
				"deduction_percent": 25,
				"rate_percent": 20,
				"notes": (
					"Image-guided procedures (every item of the Intervention Radiology imaging section) "
					"that patients have fully paid, taken from the Intervention Radiology Report. The ultrasound "
					"doctors Dr Osama and Dr Amr take turns every 3-4 months: end the rule of the doctor who "
					"leaves with a Valid to date and add the same rule for the other from the next period."
				),
				**rule,
			}
		)
		doc.insert(ignore_permissions=True)
