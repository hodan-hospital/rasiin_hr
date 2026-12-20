"""ECG ECHO Report: match each sale to its own radiology record.

The report joined radiology records by patient only, so one ECG/echo sale was repeated for
every radiology record the patient ever had (390 sales showed as 1,491 rows in Nov 2026) and
could carry another test's title. A radiology record holds its invoice (reff_invoice) and
its examination, which identify the one record that belongs to the sale.
"""

import re

import frappe

REPORT = "ECG ECHO Report"
OLD_JOIN = re.compile(r"ON\s+r\.patient\s*=\s*si\.patient", re.IGNORECASE)
NEW_JOIN = (
	"ON r.reff_invoice = si.name\n"
	"    AND r.eximination = sii.item_code\n"
	"    AND r.docstatus < 2"
)


def execute():
	if not frappe.db.exists("Report", REPORT):
		return
	query = frappe.db.get_value("Report", REPORT, "query") or ""
	if not OLD_JOIN.search(query):
		return  # already corrected, or rewritten by hand
	frappe.db.set_value("Report", REPORT, "query", OLD_JOIN.sub(NEW_JOIN, query, count=1))
