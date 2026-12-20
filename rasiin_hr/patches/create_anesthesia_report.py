"""Anesthesia Report: sales of the radiology records the anesthesia team ticked.

On a Radiology record the anesthesia team ticks "Anesthesia" when they took part. Each such
record is matched to the sold line of its invoice (reff_invoice + examination), and the line
is listed with the same columns as the Intervention Radiology Report. The report starts from
the invoice lines, so a line is listed once even when the patient has several radiology records
for the same invoice. Only fully paid invoices count. The last two columns apply the rule used
today (25% off first, then 20%); the Commission Payroll rule reads the Paid Amount column and
applies its own percentages.
"""

import frappe

REPORT = "Anesthesia Report"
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
WHERE
    si.docstatus = 1
    AND si.is_return = 0
    AND si.posting_date BETWEEN %(from_date)s AND %(to_date)s
    AND si.outstanding_amount <= 0.005
    AND sii.net_amount > 0
    AND EXISTS (
        SELECT 1 FROM `tabRadiology` r
        WHERE r.reff_invoice = si.name
            AND r.eximination = sii.item_code
            AND r.anesthesia = 1
            AND r.docstatus < 2
    )
ORDER BY
    si.posting_date DESC,
    si.name DESC;
"""


def execute():
	if not frappe.db.has_column("Radiology", "anesthesia"):
		return  # the Anesthesia checkbox comes with the HIS app; install this after it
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
