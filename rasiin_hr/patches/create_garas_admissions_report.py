"""Garas ICU Admission: what patients admitted by Dr Garas paid, for every item group.

A patient counts as admitted by Dr Garas when the Inpatient Record was created from his user
(drgaras14@gmail.com). Invoices that carry a Sales Partner (the ambulance agents) are left out, except his own partner entry (he is a doctor and an agent at once), and so is every patient whose admission has any invoice with a Sales Partner, and every patient brought by the Ilaashaqeyso team (the admission has a Patient Referral created by the mobile app user),
and so are the Drug and Oxygen item groups, which earn him nothing. The Status column is the patient's admission status (Admitted, Discharged ...). One row per sold line, only
for fully paid invoices (and returns, as negative rows). The commission rule reads the Paid
Amount column, so a later change of rate is made in the rule, not here.
"""

import frappe

REPORT = "Garas ICU Admission"
USER = "drgaras14@gmail.com"
ROLES = ["Accounts User", "Accounts Manager", "Cashier", "Doctor", "System Manager", "HR Manager"]

QUERY = """
SELECT
    si.posting_date AS "Date:Date:100",
    si.patient AS "PID:Data:120",
    si.patient_name AS "Patient Name:Data:220",
    ir.status AS "Status:Data:110",
    si.ref_practitioner AS "Consultant:Data:220",
    sii.item_group AS "Item Group:Data:150",
    sii.item_name AS "Item Name:Data:330",
    ROUND(sii.amount, 2) AS "Billed:Currency:100",
    ROUND(sii.amount - sii.net_amount, 2) AS "Discount:Currency:100",
    ROUND(sii.net_amount, 2) AS "Paid Amount:Currency:120",
    ROUND(sii.net_amount * 0.75, 2) AS "After 25%%:Currency:120",
    ROUND(sii.net_amount * 0.75 * 0.10, 2) AS "Commission - 10%%:Currency:150",
    si.name AS "Invoice:Link/Sales Invoice:170"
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
ORDER BY
    si.posting_date DESC,
    si.name DESC;
"""


def execute():
	# dev copies were first called "Garas Admissions Report": keep that report, just rename it
	if frappe.db.exists("Report", "Garas Admissions Report") and not frappe.db.exists("Report", REPORT):
		frappe.rename_doc("Report", "Garas Admissions Report", REPORT, force=True)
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
