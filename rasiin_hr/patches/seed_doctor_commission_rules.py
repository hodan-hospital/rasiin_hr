"""Starting rules for section 2 of the Doctor Commission Sheet.

These mirror what HR worked out by hand from the stand-alone reports up to
November 2026. They are ordinary records: HR can change, disable or end-date them.
"""

import frappe

RULES = [
	{
		"title": "Laboratory - Lab Director 1%",
		"employee": "HR-EMP-00162",
		"source_type": "Item Group Sales",
		"item_group": "Laboratory",
		"rate_percent": 1,
	},
	{
		"title": "EEG Sales 50%",
		"employee": "HR-EMP-00482",
		"source_type": "Report",
		"report": "EEG Sales",
		"aggregate": "Sum of Column",
		"value_column": "Net Amount",
		"rate_percent": 50,
	},
	{
		"title": "ER Trauma 10% after 25%",
		"employee": "HR-EMP-00635",
		"source_type": "Report",
		"report": "ER Trauma",
		"aggregate": "Sum of Column",
		"value_column": "Net Amount",
		"deduction_percent": 25,
		"rate_percent": 10,
	},
	{
		"title": "ECG ECHO - Dr Nidal 10% after 25%",
		"employee": "HR-EMP-00476",
		"source_type": "Report",
		"report": "ECG ECHO Report",
		"aggregate": "Sum of Column",
		"value_column": "Amount",
		"deduction_percent": 25,
		"rate_percent": 10,
		"filter_column": "Title",
		"filter_value": "echo, chocardio, radiologist",
		"notes": "Counts only the ECG ECHO Report rows whose Title is this doctor's (echocardiography or radiologist titles). Titles are typed by hand on the radiology record, so a test with no written report or a very differently spelled title is not counted for anyone. Refunds are not taken off.",
	},
	{
		"title": "ECG ECHO - Dr Mukhtar 20% after 25%",
		"employee": "HR-EMP-00573",
		"source_type": "Report",
		"report": "ECG ECHO Report",
		"aggregate": "Sum of Column",
		"value_column": "Amount",
		"deduction_percent": 25,
		"rate_percent": 20,
		"filter_column": "Title",
		"filter_value": "pediatric",
		"notes": "Counts only the ECG ECHO Report rows whose Title is this doctor's (Pediatric Cardiology Fellow). Titles are typed by hand on the radiology record, so a test with no written report or a very differently spelled title is not counted for anyone. Refunds are not taken off.",
	},
	{
		"title": "Night OPD - Dr Mukhtar consultation fees 100%",
		"employee": "HR-EMP-00573",
		"source_type": "Shift Consultation Fees",
		"practitioner": "Dr Mohamed Mukhtar Kassim",
		"from_time": "16:00:00",
		"to_time": "20:00:00",
		"time_basis": "Ticket issued in the shift and seen that day",
		"rate_percent": 100,
		"notes": "Consultation fees of patients who took a ticket between 16:00 and 20:00 and were seen that day. A ticket taken in the evening for the next day is not counted.",
	},
	# Sharing rules: the normal shares of a commission record that covers several doctors.
	# A change made on a period's row is for that period only.
	{
		"title": "Shares - Dr Abdihakim / Mohamed Zakaria / Yahye",
		"employee": "HR-EMP-00509",
		"source_type": "Shared Doctor",
		"practitioner": "Dr Abdihakim Elmi / Mohamed Zakaria / Yahye Hersi",
		"shares": '[{"employee": "HR-EMP-00509", "percent": 42.5}, {"employee": "HR-EMP-00444", "percent": 42.5}, {"employee": "HR-EMP-00435", "percent": 15}]',
		"notes": "Shares as HR paid them in October 2026, confirmed by HIS admin on 18-12-2026.",
	},
	{
		"title": "Shares - Dr Mohamed Abdelkarim / Ashraf",
		"employee": "HR-EMP-00433",
		"source_type": "Shared Doctor",
		"practitioner": "Dr Mohamed Abdelkarim / Ashraf",
		"shares": '[{"employee": "HR-EMP-00433", "percent": 60}, {"employee": "HR-EMP-00447", "percent": 40}]',
		"notes": "Shares as HR paid them in October 2026, confirmed by HIS admin on 18-12-2026.",
	},
]


def execute():
	frappe.reload_doc("rasiin_hr", "doctype", "doctor_commission_rule")
	for rule in RULES:
		if frappe.db.exists("Doctor Commission Rule", {"title": rule["title"]}):
			continue
		if not frappe.db.exists("Employee", rule["employee"]):
			continue
		if rule.get("practitioner") and not frappe.db.exists("Healthcare Practitioner", rule["practitioner"]):
			continue
		if rule.get("report") and not frappe.db.exists("Report", rule["report"]):
			continue
		if rule.get("item_group") and not frappe.db.exists("Item Group", rule["item_group"]):
			continue
		doc = frappe.new_doc("Doctor Commission Rule")
		doc.update(rule)
		doc.enabled = 1
		doc.insert(ignore_permissions=True)
