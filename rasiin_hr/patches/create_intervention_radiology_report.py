"""Intervention Radiology Report: what patients paid for the image-guided procedures.

Every radiology template whose Imaging Section is "Intervention Radiology" (biopsies, drainages,
FNAB, PCN ...) is picked up from the template itself, so an item added to that section later
appears here without touching the report. One row per sold line, only for invoices that are
fully paid (and returns, as negative rows). The last two columns apply the commission rule used
today (25% off first, then 20%); the Commission Payroll rule reads the Paid Amount column and
applies its own percentages, so a later change of rate is made in the rule, not here.
"""

import frappe

REPORT = "Intervention Radiology Report"
ROLES = ["Accounts User", "Accounts Manager", "Cashier", "Doctor", "System Manager", "HR Manager"]

QUERY = """
SELECT
    si.posting_date AS "Date:Date:100",
    si.patient AS "PID:Data:120",
    si.patient_name AS "Patient Name:Data:220",
    si.ref_practitioner AS "Consultant:Data:220",
    sii.item_name AS "Item Name:Data:330",
    ROUND(sii.amount, 2) AS "Billed:Currency:100",
    ROUND(sii.amount - sii.net_amount, 2) AS "Discount:Currency:100",
    ROUND(sii.net_amount, 2) AS "Paid Amount:Currency:120",
    ROUND(sii.net_amount * 0.75, 2) AS "After 25%%:Currency:120",
    ROUND(sii.net_amount * 0.75 * 0.20, 2) AS "Commission - 20%%:Currency:150",
    si.name AS "Invoice:Link/Sales Invoice:170"
FROM `tabSales Invoice` si
INNER JOIN `tabSales Invoice Item` sii
    ON sii.parent = si.name
INNER JOIN `tabRadiology Template` rt
    ON rt.item = sii.item_code
    AND rt.section = 'Intervention Radiology'
WHERE
    si.docstatus = 1
    AND si.posting_date BETWEEN %(from_date)s AND %(to_date)s
    AND (si.is_return = 1 OR si.outstanding_amount <= 0.005)
    AND sii.net_amount <> 0
ORDER BY
    si.posting_date DESC,
    si.name DESC;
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
	have = {row.role for row in report.get("roles")}
	for role in ROLES:
		if role not in have and frappe.db.exists("Role", role):
			report.append("roles", {"role": role})
	report.flags.ignore_permissions = True
	report.save()
