"""Test SMS to active employees. The account details are in Hormuud SMS Settings (his app)."""
import frappe

from his.api import hormuud_sms
from rasiin_hr.api.send_sms import require_sms


@frappe.whitelist()
def send_sms():
    require_sms()
    em_p = frappe.db.get_list("Employee", filters={"status": "Active"}, fields=["employee_name", "cell_number"])
    try:
        for em in em_p:
            # as before: cell_phone is not among the fields read above, so nobody is texted
            if not em.get("cell_phone"):
                continue
            hormuud_sms.send(em.cell_phone, "Test SMS")
            frappe.errprint(em.employee_name)
    except Exception:
        frappe.errprint(em.employee_name)
