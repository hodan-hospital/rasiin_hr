"""Server side of the Commission Payroll desk page.

The page is the only screen HR uses. The Doctor Commission Sheet / Rule doctypes are
storage only: they are not permitted to HR roles directly, so every read and write
goes through the role checks here.
"""

import json

import frappe
from frappe import _
from frappe.utils import add_days, add_months, cint, cstr, flt, getdate, nowdate

from rasiin_hr.rasiin_hr.doctype.doctor_commission_sheet.doctor_commission_sheet import (
	get_row_shares,
	parse_split,
	rule_split_for,
	same_split,
)
from rasiin_hr.rasiin_hr.doctype.doctor_commission_sheet_log.doctor_commission_sheet_log import add_log

SHEET = "Doctor Commission Sheet"
RULE = "Doctor Commission Rule"
MANAGER_ROLES = {"System Manager", "HR Manager"}
EDITOR_ROLES = MANAGER_ROLES | {"HR User"}

TABLES = {"doctors": "doctor_commissions", "others": "other_commissions"}
ROW_FIELDS = (
	"name", "idx", "practitioner", "employee", "employee_name", "commission_percent", "not_in_report",
	"rule", "source", "base_amount", "calculation",
	"system_amount", "adjustment", "fixed_final", "final_amount", "remark", "excluded", "locked",
	"prior_system_amount", "split_custom",
)
RULE_FIELDS = (
	"title", "enabled", "employee", "valid_from", "valid_to", "source_type", "report", "value_column",
	"item_group", "practitioner", "from_time", "to_time", "time_basis", "aggregate", "filter_column", "filter_value", "deduction_percent", "rate_percent",
	"amount_per_row", "fixed_amount", "notes", "shares",
)


# ------------------------------------------------------------------ permissions


def is_manager():
	return bool(set(frappe.get_roles()) & MANAGER_ROLES)


def require(manager=False):
	allowed = MANAGER_ROLES if manager else EDITOR_ROLES
	if not set(frappe.get_roles()) & allowed:
		frappe.throw(_("You are not permitted to use Commission Payroll."), frappe.PermissionError)


def get_sheet(name, editable=False):
	doc = frappe.get_doc(SHEET, name)
	doc.flags.ignore_permissions = True
	if editable:
		if doc.docstatus != 0:
			frappe.throw(_("This period is already approved or cancelled and cannot be changed."))
		if doc.fetch_status == "Fetching":
			frappe.throw(_("Figures are being fetched. Please wait for it to finish."))
	return doc


# ---------------------------------------------------------------- change history

LOG = "Doctor Commission Sheet Log"


def money(value):
	return frappe.utils.fmt_money(flt(value), 2)


def employee_name(employee):
	return frappe.db.get_value("Employee", employee, "employee_name", cache=True) or employee


def pay_to_text(row):
	shares = get_row_shares(row)
	if len(shares) > 1:
		return "; ".join("{0} {1}%".format(employee_name(e), flt(p)) for e, p, _a in shares)
	return employee_name(row.employee) if row.employee else ""


def snapshot(doc):
	"""What matters about each row, taken before a change so the change can be described."""
	rows = {}
	for key, table in TABLES.items():
		for row in doc.get(table):
			rows[row.name] = {
				"section": _("Section 1") if key == "doctors" else _("Section 2"),
				"label": row.get("practitioner")
				or " · ".join(filter(None, [row.employee_name, row.get("source")]))
				or _("New row"),
				"final": 0 if cint(row.excluded) else flt(row.final_amount, 2),
				"excluded": cint(row.excluded),
				"locked": cint(row.locked),
				"remark": cstr(row.remark),
				"pay_to": pay_to_text(row),
				"source": cstr(row.get("source")),
			}
	return rows


def log_diff(doc, before):
	"""One history line for each thing that differs from the snapshot."""
	after = snapshot(doc)
	for name, new in after.items():
		old = before.get(name)
		say = lambda action, a="", b="": add_log(doc.name, action, new["label"], a, b, new["section"], name)  # noqa: E731
		if not old:
			say(_("Row added"), "", money(new["final"]))
			continue
		if old["excluded"] != new["excluded"]:
			say(_("Removed from this period") if new["excluded"] else _("Restored"), money(old["final"]), money(new["final"]))
		elif old["final"] != new["final"]:
			say(_("Final amount changed"), money(old["final"]), money(new["final"]))
		if old["pay_to"] != new["pay_to"]:
			say(_("Pay to changed"), old["pay_to"] or _("nobody"), new["pay_to"] or _("nobody"))
		if old["locked"] != new["locked"]:
			say(_("Locked") if new["locked"] else _("Unlocked"))
		if old["remark"] != new["remark"]:
			say(_("Remark changed"), old["remark"] or _("(empty)"), new["remark"] or _("(empty)"))
		if old["source"] != new["source"] and old["label"] != new["label"]:
			say(_("Source changed"), old["source"], new["source"])
	for name, old in before.items():
		if name not in after:
			add_log(doc.name, _("Row deleted"), old["label"], money(old["final"]), "", old["section"], name)


@frappe.whitelist()
def get_history(sheet):
	"""Every recorded change to the period, newest first, plus changes to the commission rules."""
	require()
	created = frappe.db.get_value(SHEET, sheet, "creation")
	entries = frappe.db.sql(
		f"""select creation, owner, sheet, section, subject, action, old_value, new_value
		from `tab{LOG}` where sheet = %s or (sheet = '' and creation >= %s)
		order by creation desc, name desc limit 2000""",
		(sheet, created or "1900-01-01"),
		as_dict=True,
	)
	names = {}
	for entry in entries:
		if entry.owner not in names:
			names[entry.owner] = frappe.db.get_value("User", entry.owner, "full_name") or entry.owner
		entry.user = names[entry.owner]
	return {"entries": entries, "since": frappe.db.sql(f"select min(creation) from `tab{LOG}`")[0][0]}


# ------------------------------------------------------------------------ state


@frappe.whitelist()
def get_state(sheet=None):
	require()
	sheets = frappe.get_all(
		SHEET,
		fields=["name", "from_date", "to_date", "docstatus", "fetch_status", "grand_total"],
		order_by="to_date desc, creation desc",
		limit=36,
	)
	if sheet and not frappe.db.exists(SHEET, sheet):
		sheet = None
	if not sheet and sheets:
		live = [s for s in sheets if s.docstatus < 2]
		sheet = (live or sheets)[0].name
	return {
		"sheets": sheets,
		"sheet": serialize(get_sheet(sheet)) if sheet else None,
		"is_manager": is_manager(),
		"currency": frappe.defaults.get_global_default("currency"),
		"next_period": get_next_period(),
	}


def get_next_period():
	"""The payroll period after the latest sheet; periods run 26th to 25th."""
	last = frappe.db.sql(
		f"select max(to_date) from `tab{SHEET}` where docstatus < 2"
	)[0][0]
	if last:
		from_date = add_days(last, 1)
		to_date = add_months(last, 1)
	else:
		today = getdate(nowdate())
		to_date = today.replace(day=25)
		if today.day < 20:
			to_date = add_months(to_date, -1)
		from_date = add_days(add_months(to_date, -1), 1)
	return {"from_date": cstr(from_date), "to_date": cstr(to_date), "posting_date": cstr(to_date)}


def serialize(doc):
	data = {
		field: doc.get(field)
		for field in (
			"name", "from_date", "to_date", "posting_date", "salary_component", "company", "docstatus",
			"fetch_status", "last_fetched_on", "fetch_error",
			"doctors_system_total", "doctors_adjustment_total", "doctors_final_total",
			"other_system_total", "other_adjustment_total", "other_final_total",
			"total_system_amount", "total_adjustment", "grand_total",
		)
	}
	names = {}

	def name_of(employee):
		if employee not in names:
			names[employee] = frappe.db.get_value("Employee", employee, "employee_name") or employee
		return names[employee]

	for key, table in TABLES.items():
		data[key] = []
		for row in doc.get(table):
			out = {field: row.get(field) for field in ROW_FIELDS}
			shares = get_row_shares(row)
			# only a row divided between several people carries its shares
			out["shares"] = (
				[
					{"employee": employee, "employee_name": name_of(employee), "percent": percent, "amount": amount}
					for employee, percent, amount in shares
				]
				if len(shares) > 1
				else []
			)
			if key == "doctors":
				# the normal shares from the sharing rule, so the page can show and restore them
				normal = rule_split_for(row.practitioner, doc.to_date)
				out["rule_shares"] = [
					{"employee": s["employee"], "employee_name": name_of(s["employee"]), "percent": flt(s["percent"])}
					for s in parse_split(frappe._dict(split=normal))
				] if normal else []
			data[key].append(out)
	data["people"] = get_people(doc)
	data["previous"] = get_previous(doc)
	data["compare_options"] = get_compare_options(doc)
	# people paid last month who are not on this period at all: easy to forget
	data["previous"]["missing"] = get_missing_people(doc, data["previous"])
	data["problems"] = doc.get_problems() if doc.docstatus == 0 else []
	data["additional_salaries"] = (
		frappe.db.count(
			"Additional Salary", {"ref_doctype": SHEET, "ref_docname": doc.name, "docstatus": 1}
		)
		if doc.docstatus == 1
		else 0
	)
	return data


def get_people(doc):
	people = {}
	for key, table in TABLES.items():
		for row in doc.get(table):
			if cint(row.excluded) or (not flt(row.final_amount) and not flt(row.system_amount)):
				continue
			shares = get_row_shares(row)
			for employee, _percent, amount in shares:
				person = people.setdefault(
					employee or "",
					{
						"employee": employee,
						"employee_name": row.employee_name
						if employee == row.employee
						else frappe.db.get_value("Employee", employee, "employee_name"),
						"doctors": 0, "others": 0, "unassigned": [], "shared": 0,
					},
				)
				person[key] = flt(person[key] + amount, 2)
				if len(shares) > 1:
					person["shared"] = 1
				if not employee:
					person["unassigned"].append(row.get("practitioner") or row.get("source") or "?")
	rows = list(people.values())
	for person in rows:
		person["total"] = flt(person["doctors"] + person["others"], 2)
	return sorted(rows, key=lambda person: -person["total"])


COMPARE_KEY = "commission_payroll_compare"
EMPTY = {"source": None, "rows": {}, "people": {}, "choice": "auto", "auto": True}


def get_compare(doc):
	"""The period this user chose to compare with; 'auto' is the period just before."""
	return cstr(frappe.cache().hget(COMPARE_KEY, f"{frappe.session.user}:{doc.name}") or "auto")


def payroll_window(doc, months_back):
	start = add_months(doc.from_date, -months_back)
	return start, add_days(add_months(doc.from_date, -(months_back - 1)), -1)


def get_compare_options(doc):
	"""Earlier periods that hold something to compare with: approved periods from this
	page (row by row), and months payroll paid before the page was in use (per person)."""
	if not doc.from_date:
		return []
	fmt = lambda a, b: "{0} – {1}".format(frappe.format_value(a, {"fieldtype": "Date"}), frappe.format_value(b, {"fieldtype": "Date"}))  # noqa: E731
	options = [{"value": "auto", "label": _("Last month")}]
	sheets = frappe.db.sql(
		f"select name, from_date, to_date from `tab{SHEET}` where docstatus = 1 and to_date < %s order by to_date desc limit 24",
		doc.from_date,
		as_dict=True,
	)
	covered = set()
	# "Last month" already stands for the period just before: do not list it twice
	recent = bool(sheets) and getdate(sheets[0].to_date) >= getdate(add_days(doc.from_date, -45))
	for index, sheet in enumerate(sheets):
		covered.add(cstr(sheet.from_date))
		if recent and index == 0:
			continue
		options.append({"value": f"sheet:{sheet.name}", "label": fmt(sheet.from_date, sheet.to_date)})
	paid = frappe.db.sql(
		"""select payroll_date from `tabAdditional Salary`
		where docstatus = 1 and salary_component = %s and payroll_date between %s and %s""",
		(doc.salary_component, add_months(doc.from_date, -12), add_days(doc.from_date, -1)),
	)
	dates = [getdate(row[0]) for row in paid]
	for back in range(1 if recent else 2, 13):
		start, end = payroll_window(doc, back)
		if cstr(start) in covered:
			continue
		if any(getdate(start) <= date <= getdate(end) for date in dates):
			options.append({"value": f"payroll:{back}", "label": fmt(start, end) + " · " + _("from payroll")})
	return options


@frappe.whitelist()
def set_compare(sheet, choice):
	require()
	doc = get_sheet(sheet)
	if choice not in {option["value"] for option in get_compare_options(doc)}:
		frappe.throw(_("That period cannot be compared with."))
	frappe.cache().hset(COMPARE_KEY, f"{frappe.session.user}:{doc.name}", choice)
	return serialize(doc)


def get_missing_people(doc, previous):
	"""People paid in the compared period who have no row at all in this one."""
	on_sheet = {
		employee
		for table in TABLES.values()
		for row in doc.get(table)
		if not cint(row.excluded)
		for employee, _percent, _amount in get_row_shares(row)
	}
	return [
		{"employee": employee, "employee_name": frappe.db.get_value("Employee", employee, "employee_name") or employee, "amount": amount}
		for employee, amount in sorted(previous["people"].items(), key=lambda item: -item[1])
		if employee and employee not in on_sheet and flt(amount)
	]


def get_previous(doc):
	"""The amounts to compare against: row by row from an approved period on this page,
	or, for months before the page was in use, what payroll paid each person. Which period
	is the user's choice; left alone, it is the one just before this period."""
	if not doc.from_date:
		return dict(EMPTY)
	choice = get_compare(doc)
	kind, _sep, value = choice.partition(":")
	if kind == "sheet":
		previous = frappe.db.sql(
			f"select name, from_date, to_date from `tab{SHEET}` where docstatus = 1 and name = %s and to_date < %s",
			(value, doc.from_date),
			as_dict=True,
		)
		if previous:
			return dict(previous_from_sheet(doc, previous[0]), choice=choice, auto=False)
	elif kind == "payroll" and cint(value) in range(1, 13):
		return dict(previous_from_payroll(doc, cint(value)), choice=choice, auto=False)
	previous = frappe.db.sql(
		f"""select name, from_date, to_date from `tab{SHEET}`
		where docstatus = 1 and to_date < %s and to_date >= %s order by to_date desc limit 1""",
		(doc.from_date, add_days(doc.from_date, -45)),
		as_dict=True,
	)
	found = previous_from_sheet(doc, previous[0]) if previous else previous_from_payroll(doc, 1)
	return dict(found, choice="auto", auto=True)


def previous_from_sheet(doc, previous):
	rows, people, by_key = {}, {}, {}
	last = frappe.get_doc(SHEET, previous.name)
	for table in TABLES.values():
		for old in last.get(table):
			if cint(old.excluded):
				continue
			for employee, _percent, amount in get_row_shares(old):
				people[employee] = flt(people.get(employee, 0) + flt(amount), 2)
			key = old.get("practitioner") or old.get("rule")
			if key:
				by_key[(table, key)] = flt(old.final_amount)
	for table in TABLES.values():
		for row in doc.get(table):
			key = row.get("practitioner") or row.get("rule")
			if key:
				rows[row.name] = by_key.get((table, key), 0)
	return {"source": "sheet", "from_date": previous.from_date, "to_date": previous.to_date, "rows": rows, "people": people}


def previous_from_payroll(doc, months_back):
	start, end = payroll_window(doc, months_back)
	paid = frappe.db.sql(
		"""select employee, sum(amount) from `tabAdditional Salary`
		where docstatus = 1 and salary_component = %s and payroll_date between %s and %s
		group by employee""",
		(doc.salary_component, start, end),
	)
	if not paid:
		return {"source": None, "rows": {}, "people": {}}
	people = {employee: flt(amount, 2) for employee, amount in paid}
	# payroll only knows a person's total, so it can stand beside a row only when the
	# person has a single row this period
	rows, count = {}, {}
	rows_now = [row for table in TABLES.values() for row in doc.get(table) if not cint(row.excluded)]
	for row in rows_now:
		for employee, _percent, _amount in get_row_shares(row):
			count[employee] = count.get(employee, 0) + 1
	for row in rows_now:
		payees = [employee for employee, _percent, _amount in get_row_shares(row)]
		if all(payees) and all(count[employee] == 1 for employee in payees):
			rows[row.name] = flt(sum(people.get(employee, 0) for employee in payees), 2)
	return {"source": "payroll", "from_date": start, "to_date": end, "rows": rows, "people": people}


# ----------------------------------------------------------------------- sheets


@frappe.whitelist()
def create_sheet(from_date, to_date, posting_date=None):
	require()
	if getdate(from_date) > getdate(to_date):
		frappe.throw(_("From Date cannot be after To Date"))
	clash = frappe.db.sql(
		f"""select name from `tab{SHEET}` where docstatus < 2
			and from_date <= %s and to_date >= %s""",
		(to_date, from_date),
	)
	if clash:
		frappe.throw(_("A commission sheet already covers these dates. Open it from the period list."))
	doc = frappe.new_doc(SHEET)
	doc.update(
		{
			"from_date": from_date,
			"to_date": to_date,
			"posting_date": posting_date or to_date,
			"company": frappe.defaults.get_global_default("company"),
			"salary_component": "Doctor Commission",
		}
	)
	doc.flags.ignore_permissions = True
	doc.insert()
	add_log(doc.name, _("Period started"), "{0} – {1}".format(from_date, to_date), section=_("Period"))
	doc.fetch_figures()
	return doc.name


@frappe.whitelist()
def fetch(sheet):
	require()
	get_sheet(sheet, editable=True).fetch_figures()
	return serialize(get_sheet(sheet))


@frappe.whitelist()
def progress(sheet):
	require()
	return get_sheet(sheet).fetch_progress()


@frappe.whitelist()
def copy_last(sheet):
	require()
	doc = get_sheet(sheet, editable=True)
	before = snapshot(doc)
	result = doc.copy_adjustments_from_last_sheet()
	doc = get_sheet(sheet)
	add_log(sheet, _("Copied last month's adjustments"), section=_("Period"))
	log_diff(doc, before)
	return {"result": result, "sheet": serialize(doc)}


@frappe.whitelist()
def approve(sheet):
	require(manager=True)
	get_sheet(sheet, editable=True).submit()
	doc = get_sheet(sheet)
	add_log(sheet, _("Approved to payroll"), _("Total to pay {0}").format(money(doc.grand_total)), section=_("Period"))
	return serialize(doc)


@frappe.whitelist()
def cancel_approval(sheet):
	require(manager=True)
	doc = get_sheet(sheet)
	if doc.docstatus != 1:
		frappe.throw(_("Only an approved period can be cancelled."))
	doc.cancel()
	add_log(sheet, _("Approval cancelled"), _("Total was {0}").format(money(doc.grand_total)), section=_("Period"))
	return serialize(get_sheet(sheet))


@frappe.whitelist()
def reopen(sheet):
	"""Start a new draft from a cancelled period, keeping its figures and adjustments."""
	require(manager=True)
	old = get_sheet(sheet)
	if old.docstatus != 2:
		frappe.throw(_("Only a cancelled period can be reopened."))
	new = frappe.copy_doc(old)
	new.amended_from = None
	new.fetch_status = old.fetch_status if old.fetch_status == "Fetched" else "Not Fetched"
	new.last_fetched_on = old.last_fetched_on
	new.flags.ignore_permissions = True
	new.insert()
	add_log(new.name, _("Reopened as a new draft"), _("From the cancelled period {0}").format(old.name), section=_("Period"))
	return new.name


@frappe.whitelist()
def delete_draft(sheet):
	require(manager=True)
	get_sheet(sheet, editable=True)
	frappe.delete_doc(SHEET, sheet, ignore_permissions=True)
	add_log(sheet, _("Draft deleted"), section=_("Period"))
	return True


# ------------------------------------------------------------------------- rows


def find_row(doc, table, row):
	for child in doc.get(TABLES[table]):
		if child.name == row:
			return child
	frappe.throw(_("That row no longer exists. The page will reload."))


@frappe.whitelist()
def update_row(sheet, table, row, values):
	require()
	values = frappe.parse_json(values)
	doc = get_sheet(sheet, editable=True)
	before = snapshot(doc)
	child = find_row(doc, table, row)
	if cint(child.excluded):
		frappe.throw(_("This row is removed. Restore it before changing it."))
	if "locked" in values:
		child.locked = cint(values.get("locked"))
	if cint(child.locked) and set(values) - {"locked", "employee"}:
		frappe.throw(_("This row is locked. Unlock it before changing it."))
	if "employee" in values:
		child.employee = values.get("employee") or None
		if table == "doctors":
			child.split = None
			child.split_custom = 1 if rule_split_for(child.practitioner, doc.to_date) else 0
	if "remark" in values:
		child.remark = cstr(values.get("remark"))[:500]
	if "source" in values and table == "others" and not child.rule:
		child.source = cstr(values.get("source"))[:140]
	if "fixed_final" in values:
		child.fixed_final = cint(values.get("fixed_final"))
	if "final_amount" in values:
		child.final_amount = flt(values.get("final_amount"))
	if "adjustment" in values:
		child.fixed_final = 0
		child.adjustment = flt(values.get("adjustment"))
	if "adjustment" in values or "final_amount" in values:
		child.prior_system_amount = 0  # HR has looked at the row again
	doc.save()
	log_diff(doc, before)
	return serialize(doc)


@frappe.whitelist()
def set_split(sheet, row, shares, reset=0):
	"""Who a doctor row is paid to: one person, or several with a percentage each. A change
	here is for this period only; the normal shares live in the sharing rule. reset puts
	the rule's shares back."""
	require()
	doc = get_sheet(sheet, editable=True)
	before = snapshot(doc)
	child = find_row(doc, "doctors", row)
	if cint(child.excluded):
		frappe.throw(_("This row is removed. Restore it before changing it."))
	normal = rule_split_for(child.practitioner, doc.to_date)
	if cint(reset):
		if not normal:
			frappe.throw(_("There is no sharing rule for {0}.").format(child.practitioner))
		child.split, child.split_custom = normal, 0
		doc.save()
		log_diff(doc, before)
		return serialize(doc)
	shares = [
		{"employee": s.get("employee"), "percent": flt(s.get("percent"))}
		for s in frappe.parse_json(shares) or []
		if s.get("employee")
	]
	if not shares:
		child.employee, child.split = None, None
	elif len(shares) == 1:
		child.employee, child.split = shares[0]["employee"], None
	else:
		if any(share["percent"] <= 0 for share in shares):
			frappe.throw(_("Give every person a share above zero."))
		child.split = frappe.as_json(shares, indent=None)
	child.split_custom = 1 if normal and same_split(child.split) != normal else 0
	doc.save()
	log_diff(doc, before)
	return serialize(doc)


@frappe.whitelist()
def add_row(sheet, table, practitioner=None, employee=None):
	require()
	doc = get_sheet(sheet, editable=True)
	before = snapshot(doc)
	if table == "doctors":
		if not practitioner:
			frappe.throw(_("Choose the doctor to add."))
		if any(row.practitioner == practitioner for row in doc.doctor_commissions):
			frappe.throw(_("{0} is already on the sheet.").format(practitioner))
		doc.append("doctor_commissions", {"practitioner": practitioner, "not_in_report": 1})
	else:
		doc.append("other_commissions", {"employee": employee or None, "source": _("Manual")})
	doc.save()
	log_diff(doc, before)
	return serialize(doc)


@frappe.whitelist()
def get_person(sheet, employee):
	"""One person's whole pay picture for the period: basic salary from their salary
	structure, each commission line from this sheet, and what payroll paid them last time."""
	require()
	doc = get_sheet(sheet)
	info = frappe.db.get_value(
		"Employee", employee, ["employee_name", "designation", "department", "status"], as_dict=True
	)
	if not info:
		frappe.throw(_("Employee {0} does not exist.").format(employee))
	assignment = frappe.db.sql(
		"""select salary_structure, base, from_date from `tabSalary Structure Assignment`
		where employee = %s and docstatus = 1 and from_date <= %s order by from_date desc limit 1""",
		(employee, doc.posting_date or doc.to_date),
		as_dict=True,
	)
	lines = []
	for key, table in TABLES.items():
		for row in doc.get(table):
			if cint(row.excluded):
				continue
			shares = get_row_shares(row)
			for payee, percent, amount in shares:
				if payee != employee:
					continue
				lines.append(
					{
						"section": 1 if key == "doctors" else 2,
						"label": row.get("practitioner") or row.get("source") or "",
						"share": percent if len(shares) > 1 else None,
						"adjusted": bool(cint(row.fixed_final)),
						"amount": amount,
					}
				)
	commission = flt(sum(line["amount"] for line in lines), 2)
	slip = frappe.db.sql(
		"""select name, start_date, end_date, gross_pay, net_pay from `tabSalary Slip`
		where employee = %s and docstatus = 1 order by end_date desc limit 1""",
		employee,
		as_dict=True,
	)
	basic = flt(assignment[0].base) if assignment else 0
	return {
		"employee": employee,
		**info,
		"salary_structure": assignment[0].salary_structure if assignment else None,
		"basic": basic,
		"lines": lines,
		"commission": commission,
		"total": flt(basic + commission, 2),
		"last_commission": flt(get_previous(doc)["people"].get(employee)),
		"has_previous": bool(get_previous(doc)["source"]),
		"last_slip": slip[0] if slip else None,
	}


@frappe.whitelist()
def add_missing(sheet, employee):
	"""Put someone who was paid last month, but is on no report or rule this period, on the
	sheet as a hand-added row. The amount starts at zero: HR decides what, if anything, to pay."""
	require()
	doc = get_sheet(sheet, editable=True)
	before = snapshot(doc)
	if not frappe.db.exists("Employee", employee):
		frappe.throw(_("Employee {0} does not exist.").format(employee))
	last = flt(get_previous(doc)["people"].get(employee))
	doc.append(
		"other_commissions",
		{
			"employee": employee,
			"source": _("Manual"),
			"remark": _("Paid {0} last month").format(frappe.format_value(last, {"fieldtype": "Currency"})) if last else None,
		},
	)
	doc.save()
	log_diff(doc, before)
	return serialize(doc)


@frappe.whitelist()
def remove_row(sheet, table, row):
	"""Rows HR added are deleted. Rows from the report or a rule are kept but marked
	removed, so a refresh of the figures does not bring the payment back."""
	require()
	doc = get_sheet(sheet, editable=True)
	before = snapshot(doc)
	child = find_row(doc, table, row)
	manual = child.not_in_report if table == "doctors" else not child.rule
	if manual:
		doc.remove(child)
	else:
		child.excluded = 1
	doc.save()
	log_diff(doc, before)
	return serialize(doc)


@frappe.whitelist()
def restore_row(sheet, table, row):
	require()
	doc = get_sheet(sheet, editable=True)
	before = snapshot(doc)
	child = find_row(doc, table, row)
	child.excluded = 0
	child.fixed_final = 0
	child.adjustment = 0
	child.locked = 1 if table == "doctors" and not child.not_in_report else 0
	doc.save()
	log_diff(doc, before)
	return serialize(doc)


GARAS_PATIENTS_QUERY = """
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
    AND (IFNULL(%(status)s, '') = '' OR ir.status = %(status)s)
    AND sii.item_group NOT IN ('Drug', 'Oxygen')
    AND sii.net_amount <> 0
GROUP BY
    si.patient
ORDER BY
    SUM(sii.net_amount) DESC;
"""


@frappe.whitelist()
def export_excel(sheet):
	"""Download the period as an Excel workbook: a summary, payable per person, each section
	row by row with the compared period beside it, the split of shared records, and the change
	history. The figures are the ones on the page, so the totals always agree."""
	from io import BytesIO

	from openpyxl import Workbook
	from openpyxl.styles import Alignment, Font, PatternFill
	from openpyxl.utils import get_column_letter

	require()
	doc = get_sheet(sheet)
	previous = get_previous(doc)
	has_prev = bool(previous["source"])
	status = {0: _("Draft"), 1: _("Approved"), 2: _("Cancelled")}[doc.docstatus]
	date = lambda value: frappe.format_value(value, {"fieldtype": "Date"})  # noqa: E731
	period = "{0} to {1}".format(date(doc.from_date), date(doc.to_date))
	dark, orange, light, grey = "3B4449", "F19F21", "FFF3DC", "F4F5F6"
	money = '#,##0.00;[Red]-#,##0.00'
	book = Workbook()

	# what the "Last month" column stands for, in the user's own words
	if not has_prev:
		compared = ""
	elif previous["source"] == "sheet":
		compared = _("the approved period {0} to {1}").format(date(previous["from_date"]), date(previous["to_date"]))
	else:
		compared = _("what commission payroll paid between {0} and {1}").format(date(previous["from_date"]), date(previous["to_date"]))
	compare_head = (_("Last month") if previous.get("auto", True) else _("Compared period")) + (
		" ({0} - {1})".format(date(previous["from_date"]), date(previous["to_date"])) if has_prev else ""
	)

	def write(ws, title, headers, rows, money_from, total_label=None, widths=None, skip_total=()):
		ws.append([_("Hodan Hospital - Commission Payroll")])
		ws.append(["{0} · {1} · {2}".format(title, period, status)])
		ws["A1"].font = Font(bold=True, size=14, color=dark)
		ws["A2"].font = Font(bold=True, color="6F7A81")
		ws.append([])
		ws.append(headers)
		for cell in ws[4]:
			cell.font = Font(bold=True, color="FFFFFF")
			cell.fill = PatternFill("solid", fgColor=dark)
			cell.alignment = Alignment(horizontal="right" if cell.column >= money_from else "left", vertical="center", wrap_text=True)
		for row in rows:
			ws.append(row)
		last = ws.max_row
		if total_label and rows:
			total = [total_label] + [None] * (len(headers) - 1)
			for col in range(money_from, len(headers) + 1):
				if col in skip_total:
					continue
				if all(isinstance(row[col - 1], (int, float)) or row[col - 1] is None for row in rows):
					letter = get_column_letter(col)
					total[col - 1] = "=SUM({0}5:{0}{1})".format(letter, last)
			ws.append(total)
			for cell in ws[ws.max_row]:
				cell.font = Font(bold=True)
				cell.fill = PatternFill("solid", fgColor=light)
		for line in ws.iter_rows(min_row=5):
			for cell in line:
				if cell.column >= money_from and (isinstance(cell.value, (int, float)) or str(cell.value or "").startswith("=")):
					cell.number_format = money
		for index, width in enumerate(widths or [], 1):
			ws.column_dimensions[get_column_letter(index)].width = width
		ws.row_dimensions[4].height = 32
		ws.freeze_panes = "A5"
		ws.sheet_properties.tabColor = orange

	def money_cells(ws, first_col):
		for line in ws.iter_rows(min_row=1):
			for cell in line:
				if cell.column >= first_col and isinstance(cell.value, (int, float)):
					cell.number_format = money

	people_now = get_people(doc)
	missing = get_missing_people(doc, previous) if has_prev else []
	problems = doc.get_problems() if doc.docstatus == 0 else []
	prev_total = flt(sum(previous["people"].values()), 2) if has_prev else None

	# 1. summary
	ws = book.active
	ws.title = "Summary"
	ws.append([_("Hodan Hospital - Commission Payroll")])
	ws.append(["{0} · {1}".format(period, status)])
	ws["A1"].font = Font(bold=True, size=14, color=dark)
	ws["A2"].font = Font(bold=True, color="6F7A81")
	ws.append([])
	ws.append([_("Payroll date"), date(doc.posting_date)])
	ws.append([_("Salary component"), doc.salary_component])
	ws.append([_("Figures fetched on"), frappe.format_value(doc.last_fetched_on, {"fieldtype": "Datetime"}) if doc.last_fetched_on else _("not fetched yet")])
	ws.append([])
	ws.append(["", _("System amount"), _("Adjustment"), _("Final amount"), _("Rows")])
	for cell in ws[ws.max_row]:
		cell.font = Font(bold=True, color="FFFFFF")
		cell.fill = PatternFill("solid", fgColor=dark)
		cell.alignment = Alignment(horizontal="left" if cell.column == 1 else "right")
	head = ws.max_row
	live = lambda table: len([r for r in doc.get(table) if not cint(r.excluded)])  # noqa: E731
	ws.append([_("Section 1 - Doctors Net Commission"), flt(doc.doctors_system_total), flt(doc.doctors_adjustment_total), flt(doc.doctors_final_total), live("doctor_commissions")])
	ws.append([_("Section 2 - Other Commissions"), flt(doc.other_system_total), flt(doc.other_adjustment_total), flt(doc.other_final_total), live("other_commissions")])
	ws.append([_("Total to pay"), "=SUM(B{0}:B{1})".format(head + 1, head + 2), "=SUM(C{0}:C{1})".format(head + 1, head + 2), "=SUM(D{0}:D{1})".format(head + 1, head + 2), "=SUM(E{0}:E{1})".format(head + 1, head + 2)])
	for cell in ws[ws.max_row]:
		cell.font = Font(bold=True)
		cell.fill = PatternFill("solid", fgColor=light)
	ws.append([_("People paid"), len([p for p in people_now if p["employee"] and p["total"] > 0])])
	ws.append([])
	if has_prev:
		ws.append([_("Compared with"), compared])
		ws.append([_("Compared total"), prev_total])
		ws.append([_("Difference"), flt(doc.grand_total - prev_total, 2), "{0}%".format(round((doc.grand_total - prev_total) / prev_total * 100, 1)) if prev_total else ""])
		if missing:
			ws.append([_("Paid then, not on this period"), flt(sum(m["amount"] for m in missing), 2), ", ".join(m["employee_name"] for m in missing)])
		ws.append([])
	if doc.docstatus == 0:
		ws.append([_("Before you approve"), "; ".join(problems) if problems else _("Nothing to fix")])
	ws.append([_("Exported by"), "{0} · {1}".format(frappe.db.get_value("User", frappe.session.user, "full_name") or frappe.session.user, frappe.format_value(frappe.utils.now_datetime(), {"fieldtype": "Datetime"}))])
	for line in ws.iter_rows(min_row=4):
		if line[0].row != head and not line[0].font.bold:
			line[0].font = Font(bold=True)
	money_cells(ws, 2)
	ws.column_dimensions["A"].width = 38
	for col, width in zip("BCDE", (22, 16, 16, 10)):
		ws.column_dimensions[col].width = width
	ws.sheet_properties.tabColor = dark

	# 2. payable per person; people paid before but not on this period close the table
	ws = book.create_sheet("Payable per person")
	people = []
	for person in people_now:
		before = flt(previous["people"].get(person["employee"])) if has_prev else None
		people.append([
			person["employee"] or "", person["employee_name"] or _("No employee chosen"),
			person["doctors"], person["others"], person["total"],
			*([before, flt(person["total"] - before, 2)] if has_prev else []),
			_("Shares a split record") if person.get("shared") else "",
		])
	for m in missing:
		people.append([m["employee"], "{0} ({1})".format(m["employee_name"], _("not on this period")), 0, 0, 0, flt(m["amount"]), -flt(m["amount"]), ""])
	write(ws, _("Payable per person"),
		[_("Employee"), _("Name"), _("Doctors"), _("Other"), _("Payable"), *([compare_head, _("Change")] if has_prev else []), _("Note")],
		people, 3, _("Grand total"), [16, 44, 15, 15, 15] + ([24, 15] if has_prev else []) + [24],
		skip_total=(8,) if has_prev else (6,))

	def state(row):
		parts = []
		if cint(row.excluded):
			return _("Removed")
		if cint(row.locked):
			parts.append(_("Locked"))
		if cint(row.fixed_final) or flt(row.adjustment):
			parts.append(_("Adjusted"))
		if cint(row.get("split_custom")):
			parts.append(_("Shares differ from the sharing rule"))
		if flt(row.get("prior_system_amount")):
			parts.append(_("Figure changed, was {0}").format(frappe.utils.fmt_money(row.prior_system_amount)))
		return ", ".join(parts)

	def pay_to(row):
		shares = get_row_shares(row)
		if len(shares) < 2:
			return row.employee or "", row.employee_name or ""
		names = ["{0} {1}% = {2}".format(frappe.db.get_value("Employee", e, "employee_name") or e, flt(p), frappe.utils.fmt_money(a)) for e, p, a in shares]
		return _("Split"), "; ".join(names)

	def paid(row):
		return 0 if cint(row.excluded) else flt(row.final_amount)

	def compared_cells(row):
		if not has_prev:
			return []
		before = previous["rows"].get(row.name)
		if before is None:
			return [None, None]
		return [flt(before), flt(paid(row) - flt(before), 2)]

	compared_heads = [compare_head, _("Change")] if has_prev else []

	# 3. section 1
	rows = []
	for row in sorted(doc.doctor_commissions, key=lambda r: (cint(r.excluded), -flt(r.final_amount))):
		employee, name = pay_to(row)
		rows.append([row.practitioner, employee, name, flt(row.commission_percent), flt(row.system_amount),
			0 if cint(row.excluded) else flt(row.adjustment), paid(row), *compared_cells(row), state(row), row.remark or ""])
	last_col = 7 + len(compared_heads)
	write(book.create_sheet("Doctors"), _("Section 1 - Doctors Net Commission"),
		[_("Doctor"), _("Employee"), _("Pay to"), _("Average rate %"), _("System amount"), _("Adjustment"), _("Final amount"), *compared_heads, _("Status"), _("Remark")],
		rows, 5, _("Section total"), [36, 16, 44, 15, 16, 14, 16] + ([24, 14] if has_prev else []) + [34, 34],
		skip_total=(last_col,) if has_prev else ())

	# 4. section 2
	rows = []
	for row in sorted(doc.other_commissions, key=lambda r: (cint(r.excluded), -flt(r.final_amount))):
		rows.append([row.employee or "", row.employee_name or "", row.source or "", row.calculation or "", flt(row.system_amount),
			0 if cint(row.excluded) else flt(row.adjustment), paid(row), *compared_cells(row), state(row), row.remark or ""])
	write(book.create_sheet("Other commissions"), _("Section 2 - Other Commissions"),
		[_("Employee"), _("Pay to"), _("Source"), _("Calculation"), _("System amount"), _("Adjustment"), _("Final amount"), *compared_heads, _("Status"), _("Remark")],
		rows, 5, _("Section total"), [16, 36, 34, 46, 16, 14, 16] + ([24, 14] if has_prev else []) + [34, 34],
		skip_total=(last_col,) if has_prev else ())

	# 5. what each doctor's system amount is made of, item group by item group
	rows = []
	for row in sorted(doc.doctor_commissions, key=lambda r: (cint(r.excluded), -flt(r.final_amount))):
		if cint(row.excluded) or not row.breakdown:
			continue
		for part in sorted(frappe.parse_json(row.breakdown), key=lambda x: -flt(x.get("net_commission"))):
			rows.append([row.practitioner, part.get("item_group") or "", flt(part.get("gross_sales")), flt(part.get("expense_percent")),
				flt(part.get("net_sales")), flt(part.get("commission_percent")), flt(part.get("net_commission"))])
	if rows:
		write(book.create_sheet("Doctor breakdown"), _("What each doctor's system amount is made of"),
			[_("Doctor"), _("Item group"), _("Gross sales"), _("Expense %"), _("Net sales"), _("Commission %"), _("Net commission")],
			rows, 3, _("Total"), [44, 22, 16, 12, 16, 14, 16], skip_total=(4, 6))

	# 6. the rules behind Section 2 and the shares, as they stood at the end of the period
	rule_rows = []
	for rule in frappe.get_all("Doctor Commission Rule", filters={"enabled": 1},
			fields=["title", "employee", "employee_name", "source_type", "report", "value_column", "item_group", "aggregate", "deduction_percent", "rate_percent", "amount_per_row", "fixed_amount", "valid_from", "valid_to"],
			order_by="title"):
		if (rule.valid_from and rule.valid_from > doc.to_date) or (rule.valid_to and rule.valid_to < doc.to_date):
			continue
		basis = rule.report or rule.item_group or ""
		if rule.value_column:
			basis = "{0} - {1}".format(basis, rule.value_column)
		rule_rows.append([rule.title, rule.employee or "", rule.employee_name or "", rule.source_type or "", basis,
			rule.aggregate or "", flt(rule.deduction_percent), flt(rule.rate_percent), flt(rule.amount_per_row) or flt(rule.fixed_amount) or None,
			date(rule.valid_from) if rule.valid_from else "", date(rule.valid_to) if rule.valid_to else ""])
	if rule_rows:
		write(book.create_sheet("Rules"), _("Commission rules in force at the end of the period"),
			[_("Rule"), _("Employee"), _("Name"), _("Source"), _("Based on"), _("Calculation"), _("Deduction %"), _("Rate %"), _("Amount"), _("Valid from"), _("Valid to")],
			rule_rows, 7, None, [46, 16, 32, 16, 44, 18, 12, 10, 12, 12, 12])

	# 7. who gets what from a split record
	rows = []
	for row in sorted(doc.doctor_commissions, key=lambda r: -flt(r.final_amount)):
		shares = get_row_shares(row)
		if cint(row.excluded) or len(shares) < 2:
			continue
		for employee, percent, amount in shares:
			rows.append([row.practitioner, employee, frappe.db.get_value("Employee", employee, "employee_name") or employee, flt(percent), flt(amount),
				_("Differs from the sharing rule") if cint(row.get("split_custom")) else ""])
	if rows:
		write(book.create_sheet("Shares"), _("Split doctor records"),
			[_("Doctor record"), _("Employee"), _("Name"), _("Share %"), _("Amount"), _("Note")],
			rows, 4, _("Total"), [46, 16, 38, 12, 16, 34], skip_total=(4,))

	# 8. Dr Garas: his commission rows and every invoice line behind the admissions row
	garas = "HR-EMP-00635"
	garas_rows = [r for r in doc.other_commissions if r.employee == garas and not cint(r.excluded)]
	if garas_rows:
		from frappe.desk.query_report import run as run_query_report

		rows = [[r.source or "", r.calculation or "", flt(r.system_amount), 0 if cint(r.excluded) else flt(r.adjustment), paid(r), state(r), r.remark or ""] for r in garas_rows]
		ws = book.create_sheet("Dr Garas")
		write(ws, _("Dr Garas - commission rows"),
			[_("Source"), _("Calculation"), _("System amount"), _("Adjustment"), _("Final amount"), _("Status"), _("Remark")],
			rows, 3, _("Total"), [34, 52, 16, 14, 16, 14, 30], skip_total=(6,))
		money_names = ("Billed", "Discount", "Paid Amount", "After 25%", "Commission - 10%")
		hint_row = ws.max_row + 1
		ws.append([])
		ws.append([_("Left out of both tables: invoices and admissions with a Sales Partner (except Dr Garas's own entry), patients brought by the Ilaashaqeyso team (referral created by the mobile app user), Drug and Oxygen lines, unpaid invoices.")])
		ws.cell(ws.max_row, 1).font = Font(italic=True, color="6F7A81")

		def add_table(report, title):
			"""The report's rows below what is already on the sheet, with a SUM row."""
			filters = {"from_date": str(doc.from_date), "to_date": str(doc.to_date), "status": ""}
			if report == "patients":
				data = frappe.db.sql(GARAS_PATIENTS_QUERY, filters, as_list=True)
				columns = [c[0].split(":")[0] for c in frappe.db._cursor.description]
			if report != "patients":
				result = run_query_report(report, filters)
				columns = [c["label"] for c in result["columns"]]
				keys = [c["fieldname"] for c in result["columns"]]
				data = [[row.get(k) for k in keys] for row in result["result"] if isinstance(row, dict)]
			lines = data
			ws.append([])
			ws.append([title])
			start = ws.max_row
			ws.cell(start, 1).font = Font(bold=True, size=12, color=dark)
			ws.append(columns)
			header = ws.max_row
			for cell in ws[header]:
				cell.font = Font(bold=True, color="FFFFFF")
				cell.fill = PatternFill("solid", fgColor=dark)
			first = header + 1
			for line in lines:
				ws.append([v.strftime("%d-%m-%Y %H:%M") if hasattr(v, "hour") else v.strftime("%d-%m-%Y") if hasattr(v, "strftime") else v for v in line])
			last = ws.max_row
			money_cols = [i for i, c in enumerate(columns, 1) if c in money_names]
			if lines:
				total = [_("Total")] + [None] * (len(columns) - 1)
				for i in money_cols:
					letter = get_column_letter(i)
					total[i - 1] = "=SUM({0}{1}:{0}{2})".format(letter, first, last)
				ws.append(total)
				for cell in ws[ws.max_row]:
					cell.font = Font(bold=True)
					cell.fill = PatternFill("solid", fgColor=light)
			for i in money_cols:
				for r in range(first, ws.max_row + 1):
					ws.cell(r, i).number_format = money
			return start

		starts = []
		if frappe.db.exists("Report", "Garas Admissions Report"):
			starts.append((_("Invoice lines"), add_table("Garas Admissions Report", _("Patients admitted by Dr Garas - invoice lines"))))
		starts.append((_("One row per patient"), add_table("patients", _("Patients admitted by Dr Garas - one row per patient"))))
		ws.cell(hint_row, 1).value = "  |  ".join("{0}: row {1}".format(name, row) for name, row in starts)
		ws.cell(hint_row, 1).font = Font(italic=True, color="6F7A81")
		for i, width in enumerate([34, 52, 16, 14, 16, 14, 30, 18, 14, 14, 14, 16, 22, 14, 14, 14, 14, 14, 16], 1):
			ws.column_dimensions[get_column_letter(i)].width = max(ws.column_dimensions[get_column_letter(i)].width or 0, width)

	# 9. change history
	history = get_history(sheet)["entries"]
	rows = [[date(str(h.creation)[:10]), str(h.creation)[11:16], h.user, h.section or "", h.subject or "", h.action, h.old_value or "", h.new_value or ""] for h in history]
	write(book.create_sheet("Change history"), _("Change history"),
		[_("Date"), _("Time"), _("Who"), _("Section"), _("Row"), _("Change"), _("Before"), _("After")],
		rows, 99, None, [12, 8, 26, 12, 44, 26, 44, 44])

	for sheet_ws in book.worksheets:
		sheet_ws.page_setup.orientation = "landscape"
		sheet_ws.page_setup.fitToWidth = 1
		sheet_ws.page_setup.fitToHeight = 0
		sheet_ws.sheet_properties.pageSetUpPr.fitToPage = True
		sheet_ws.print_title_rows = "4:4" if sheet_ws.title != "Summary" else None

	output = BytesIO()
	book.save(output)
	frappe.response["filename"] = "Commission Payroll {0} to {1} ({2}).xlsx".format(doc.from_date, doc.to_date, status)
	frappe.response["filecontent"] = output.getvalue()
	frappe.response["type"] = "binary"


@frappe.whitelist()
def get_rates(sheet, row):
	"""The item group rates behind a doctor's average rate: what was earned this period
	(when the figures hold it) and the rates set on the doctor's record."""
	require()
	doc = get_sheet(sheet)
	child = find_row(doc, "doctors", row)
	period = frappe.parse_json(child.breakdown) if child.breakdown else []
	configured, deduction = [], 0
	if child.practitioner and frappe.db.exists("Healthcare Practitioner", child.practitioner):
		configured = frappe.get_all(
			"Commission",
			filters={"parent": child.practitioner, "parenttype": "Healthcare Practitioner", "percent": (">", 0)},
			fields=["item_group", "percent"],
			order_by="percent desc, item_group asc",
		)
		deduction = flt(
			frappe.db.get_value("Healthcare Practitioner", child.practitioner, "deduction_commission_percentage")
		)
	return {
		"practitioner": child.practitioner,
		"average": flt(child.commission_percent),
		"system_amount": flt(child.system_amount),
		"adjustment": flt(child.adjustment),
		"final_amount": flt(child.final_amount),
		"set_amount": 0,
		"removed": cint(child.excluded),
		"remark": child.remark,
		"dates": [doc.from_date, doc.to_date],
		"period": period,
		"configured": configured,
		"deduction_percent": deduction,
	}


@frappe.whitelist()
def get_build(sheet, row):
	"""How a section 2 amount was built: the rule, each step with its figure, then HR's change."""
	require()
	doc = get_sheet(sheet)
	child = find_row(doc, "others", row)
	out = {
		"employee_name": child.employee_name or child.employee,
		"source": child.source,
		"manual": not child.rule,
		"steps": [],
		"system_amount": flt(child.system_amount),
		"adjustment": flt(child.adjustment),
		"final_amount": flt(child.final_amount),
		"set_amount": 0,
		"removed": cint(child.excluded),
		"remark": child.remark,
		"period": [doc.from_date, doc.to_date],
	}
	if not child.rule or not frappe.db.exists(RULE, child.rule):
		return out

	rule = frappe.get_doc(RULE, child.rule)
	base = flt(child.base_amount)
	steps = []
	if rule.source_type == "Fixed Amount":
		steps.append({"label": _("Fixed amount set on the rule"), "value": flt(rule.fixed_amount), "money": 1})
		amount = flt(rule.fixed_amount)
	elif rule.source_type == "Report" and rule.aggregate == "Number of Rows":
		steps.append({"label": _("Rows in the report '{0}' for the period").format(rule.report), "value": base, "money": 0})
		amount = base * flt(rule.amount_per_row)
		steps.append({"label": _("Multiplied by {0} per row").format(frappe.format_value(flt(rule.amount_per_row), {"fieldtype": "Float", "precision": 2})), "value": amount, "money": 1})
	else:
		if rule.source_type == "Shift Consultation Fees":
			from rasiin_hr.rasiin_hr.doctype.doctor_commission_sheet.doctor_commission_sheet import get_shift_tickets

			tickets = get_shift_tickets(rule, doc.from_date, doc.to_date)
			out["tickets"] = [
				{
					"patient_name": t.patient_name, "date": t.date, "issued": t.issued, "seen": t.seen,
					"paid_amount": t.paid_amount, "counted": t.counted, "reason": t.reason,
				}
				for t in tickets
			]
			label = _("Consultation fees paid on {0} tickets of {1}, shift {2} to {3}").format(
				len([t for t in tickets if t.counted]), rule.practitioner, cstr(rule.from_time)[:5], cstr(rule.to_time)[:5]
			)
		elif rule.source_type == "Item Group Sales":
			label = _("Net invoiced sales of item group '{0}' in the period (returns deducted)").format(rule.item_group)
		else:
			label = _("Report '{0}': the '{1}' column added up").format(rule.report, rule.value_column)
			if rule.filter_column:
				label += " " + _("(only rows where {0} contains: {1})").format(rule.filter_column, rule.filter_value)
		steps.append({"label": label, "value": base, "money": 1})
		amount = base
		if flt(rule.deduction_percent):
			amount = amount * (100 - flt(rule.deduction_percent)) / 100
			steps.append({"label": _("Less {0}% taken off first").format(f"{flt(rule.deduction_percent):g}"), "value": amount, "money": 1})
		amount = amount * flt(rule.rate_percent) / 100
		steps.append({"label": _("Commission at {0}%").format(f"{flt(rule.rate_percent):g}"), "value": amount, "money": 1})

	out.update(
		{
			"steps": steps,
			"rule_title": rule.title,
			"rule_notes": rule.notes,
			"valid_from": rule.valid_from,
			"valid_to": rule.valid_to,
			# the rule may have been edited after these figures were fetched
			"rule_changed": abs(flt(amount, 2) - flt(child.system_amount, 2)) > 0.01,
		}
	)
	return out


# ------------------------------------------------------------------------ rules


@frappe.whitelist()
def get_rules():
	require()
	return frappe.get_all(
		RULE, fields=["name", "employee_name", *RULE_FIELDS], order_by="enabled desc, title asc"
	)


@frappe.whitelist()
def save_rule(values, name=None):
	require(manager=True)
	values = frappe.parse_json(values)
	doc = frappe.get_doc(RULE, name) if name else frappe.new_doc(RULE)
	old = {field: cstr(doc.get(field)) for field in RULE_FIELDS}
	for field in RULE_FIELDS:
		if field in values:
			doc.set(field, values.get(field))
	doc.flags.ignore_permissions = True
	doc.save()
	changed = [field for field in RULE_FIELDS if old[field] != cstr(doc.get(field))]
	if changed or not name:
		label = lambda field: doc.meta.get_label(field)  # noqa: E731
		add_log(
			"",
			_("Rule changed") if name else _("Rule created"),
			doc.title,
			"; ".join("{0}: {1}".format(label(f), old[f] or "–") for f in changed) if name else "",
			"; ".join("{0}: {1}".format(label(f), cstr(doc.get(f)) or "–") for f in changed),
			_("Rules"),
		)
	return doc.name
