"""Garas Patients Report: the same figures as the Garas Admissions Report, one row per patient.

Same rules (patients admitted from Dr Garas's user, no Sales Partner, Drug and Oxygen left out,
paid invoices only), but the lines of each patient are added up into one row together with the
patient's details: age, gender, mobile, admission and discharge, the Inpatient Record, bed, type and diagnosis.
The totals equal the Garas Admissions Report, so either can be used to check the other.
"""

import frappe

REPORT = "Garas Patients Report"
ROLES = ["Accounts User", "Accounts Manager", "Cashier", "Doctor", "System Manager", "HR Manager"]

QUERY = """
SELECT
    si.patient AS "PID:Data:120",
    MAX(si.patient_name) AS "Patient Name:Data:220",
    MAX(ir.age) AS "Age:Data:70",
    MAX(ir.gender) AS "Gender:Data:80",
    MAX(ir.mobile) AS "Mobile:Data:120",
    IF(SUM(ir.status = 'Admitted') > 0, 'Admitted', MAX(ir.status)) AS "Status:Data:110",
    MIN(ir.admitted_datetime) AS "Admitted On:Datetime:150",
    MAX(ir.discharge_datetime) AS "Discharged On:Datetime:150",
    MAX(ir.name) AS "Inpatient Record:Link/Inpatient Record:170",
    MAX(ir.bed) AS "Bed:Data:120",
    MAX(ir.type) AS "Admission Type:Data:130",
    MAX(ir.diagnose) AS "Diagnosis:Data:220",
    COUNT(DISTINCT si.name) AS "Invoices:Int:80",
    COUNT(*) AS "Lines:Int:70",
    ROUND(SUM(sii.amount), 2) AS "Billed:Currency:100",
    ROUND(SUM(sii.amount - sii.net_amount), 2) AS "Discount:Currency:100",
    ROUND(SUM(sii.net_amount), 2) AS "Paid Amount:Currency:120",
    ROUND(SUM(sii.net_amount) * 0.75, 2) AS "After 25%%:Currency:120",
    ROUND(SUM(sii.net_amount) * 0.75 * 0.10, 2) AS "Commission - 10%%:Currency:150"
FROM `tabSales Invoice` si
INNER JOIN `tabInpatient Record` ir
    ON ir.name = si.inpatient_record
    AND ir.owner = 'drgaras14@gmail.com'
INNER JOIN `tabSales Invoice Item` sii
    ON sii.parent = si.name
WHERE
    si.docstatus = 1
    AND si.posting_date BETWEEN %(from_date)s AND %(to_date)s
    AND (si.is_return = 1 OR si.outstanding_amount <= 0.005)
    AND (si.sales_partner IS NULL OR si.sales_partner IN ('', 'Dr Ibrahim Garas'))
    AND NOT EXISTS (
        SELECT 1 FROM `tabSales Invoice` sp
        WHERE sp.inpatient_record = si.inpatient_record
        AND sp.docstatus = 1
        AND sp.sales_partner IS NOT NULL AND sp.sales_partner NOT IN ('', 'Dr Ibrahim Garas')
    )
    AND NOT EXISTS (
        SELECT 1 FROM `tabPatient Referral` pr
        WHERE pr.owner = 'mobileapp@gmail.com'
        AND pr.docstatus < 2
        AND (pr.name = ir.patient_referral OR pr.inpatient_record = ir.name)
    )
    AND (IFNULL(%(status)s, '') IN ('', 'All') OR ir.status = %(status)s)
    AND sii.item_group NOT IN ('Drug', 'Oxygen')
    AND sii.net_amount <> 0
GROUP BY
    si.patient
ORDER BY
    SUM(sii.net_amount) DESC;
"""


def execute():
	if frappe.db.exists("Report", REPORT):
		report = frappe.get_doc("Report", REPORT)
	else:
		report = frappe.new_doc("Report")
		report.report_name = REPORT
	report.update(
		{
			"ref_doctype": "Sales Invoice",
			"module": "HIS",
			"report_type": "Query Report",
			"is_standard": "No",
			"add_total_row": 1,
			"query": QUERY.strip(),
		}
	)
	if not report.get("filters"):
		for label, fieldname in (("From Date", "from_date"), ("To Date", "to_date")):
			report.append("filters", {"label": label, "fieldname": fieldname, "fieldtype": "Date", "mandatory": 1})
	status = next((row for row in report.get("filters") if row.fieldname == "status"), None)
	if not status:
		status = report.append("filters", {"fieldname": "status"})
	status.update({"label": "Status", "fieldtype": "Select", "options": "All\nAdmitted\nDischarged", "default": "All", "mandatory": 0})
	have = {row.role for row in report.get("roles")}
	for role in ROLES:
		if role not in have and frappe.db.exists("Role", role):
			report.append("roles", {"role": role})
	report.flags.ignore_permissions = True
	report.save()
