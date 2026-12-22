"""SMS to one number. The account details are in Hormuud SMS Settings (his app)."""
import frappe
from frappe import _

from his.api import hormuud_sms


def require_sms():
    frappe.only_for("System Manager")
    if not hormuud_sms.settings().enabled:
        frappe.throw(_("SMS is switched off (Hormuud SMS Settings)"))


@frappe.whitelist()
def send_sms_for_all_emp(list_off_emp):
    frappe.only_for("System Manager")


@frappe.whitelist()
def send_sms(mobile="0612926234", messge="test"):
    require_sms()
    return hormuud_sms.send(mobile, messge)
