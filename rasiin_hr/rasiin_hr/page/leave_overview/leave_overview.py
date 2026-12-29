# Copyright (c) 2026, Rasiin Tech and contributors
# For license information, please see license.txt

"""Leave Overview: one read-only desk page with the whole leave picture of a year.

Allocated, carried and expired days come from the Leave Ledger (what HRMS itself uses for balances),
days taken from approved Leave Applications, the monthly trend from Attendance marked On Leave."""

from collections import defaultdict

import frappe
from frappe import _
from frappe.utils import add_days, cint, date_diff, flt, getdate, nowdate

ROLES = ("System Manager", "HR Manager", "HR User")
# the columns of the employee table; every other leave type is shown together as "Other"
MAIN_TYPES = ["Annual Leave", "Sick Leave", "Mariage Leave", "Maternity Leave"]
LOW_BALANCE_DAYS = 3
HIGH_USE_PERCENT = 80
UPCOMING_DAYS = 30


def check_access():
	frappe.only_for(ROLES)


def period_of(year):
	year = cint(year) or getdate(nowdate()).year
	return year, f"{year}-01-01", f"{year}-12-31"


@frappe.whitelist()
def get_state(year: int | str | None = None, department: str | None = None, branch: str | None = None):
	check_access()
	year, start, end = period_of(year)
	today = getdate(nowdate())

	employees = get_employees(department, branch)
	names = set(employees)
	figures = ledger_figures(start, end)
	taken = taken_figures(start, end)
	open_apps = applications(start, end, names, docstatus=0)
	on_leave = current_leave(today, today, names)
	upcoming = current_leave(add_days(today, 1), add_days(today, UPCOMING_DAYS), names, starting=True)
	last_leave = dict(
		frappe.db.sql(
			"""select employee, max(to_date) from `tabLeave Application`
			where docstatus = 1 and status = 'Approved' and to_date < %s group by employee""",
			today,
		)
	)

	on_leave_set = {a["employee"] for a in on_leave}
	pending_count = defaultdict(int)
	for a in open_apps:
		if a["status"] == "Open":
			pending_count[a["employee"]] += 1

	type_names = set(MAIN_TYPES)
	rows = []
	for name, emp in employees.items():
		types = {}
		for leave_type in set(figures.get(name, {})) | set(taken.get(name, {})):
			f = figures.get(name, {}).get(leave_type, {})
			used = flt(taken.get(name, {}).get(leave_type))
			allocated = flt(f.get("allocated")) + flt(f.get("carried")) - flt(f.get("expired"))
			types[leave_type] = {
				"allocated": flt(f.get("allocated"), 2),
				"carried": flt(f.get("carried"), 2),
				"expired": flt(f.get("expired"), 2),
				"taken": flt(used, 2),
				"balance": flt(allocated - used, 2) if f else None,
			}
			type_names.add(leave_type)

		total_allocated = sum(t["allocated"] + t["carried"] - t["expired"] for t in types.values())
		total_taken = sum(t["taken"] for t in types.values() if t["balance"] is not None)
		annual = types.get("Annual Leave")
		flags = []
		if not any(t["balance"] is not None for t in types.values()):
			flags.append("none")
		if name in on_leave_set:
			flags.append("on_leave")
		if pending_count.get(name):
			flags.append("pending")
		if any(t["balance"] is not None and t["balance"] < 0 for t in types.values()):
			flags.append("negative")
		if annual and annual["balance"] is not None and 0 <= annual["balance"] <= LOW_BALANCE_DAYS:
			flags.append("low")
		if total_allocated and total_taken * 100 / total_allocated >= HIGH_USE_PERCENT:
			flags.append("high")
		if "none" not in flags and not any(t["taken"] for t in types.values()):
			flags.append("unused")

		rows.append(
			{
				"employee": name,
				"employee_name": emp.employee_name,
				"department": emp.department or "",
				"branch": emp.branch or "",
				"gender": emp.gender or "",
				"date_of_joining": emp.date_of_joining,
				"types": types,
				"allocated": flt(total_allocated, 2),
				"taken": flt(sum(t["taken"] for t in types.values()), 2),
				"balance": flt(sum(t["balance"] for t in types.values() if t["balance"] is not None), 2),
				"last_leave": last_leave.get(name),
				"pending": pending_count.get(name, 0),
				"flags": flags,
			}
		)
	rows.sort(key=lambda r: (r["employee_name"] or "").lower())

	by_type = summarise_types(rows, sorted(type_names, key=lambda t: (t not in MAIN_TYPES, MAIN_TYPES.index(t) if t in MAIN_TYPES else 0, t)), open_apps)
	by_department = summarise_departments(rows, on_leave_set)
	totals = {
		"employees": len(rows),
		"with_leave": sum(1 for r in rows if "none" not in r["flags"]),
		"without_leave": sum(1 for r in rows if "none" in r["flags"]),
		"allocated": flt(sum(r["allocated"] for r in rows), 2),
		"taken": flt(sum(r["taken"] for r in rows), 2),
		"balance": flt(sum(r["balance"] for r in rows), 2),
		"on_leave": len(on_leave_set),
		"pending": sum(1 for a in open_apps if a["status"] == "Open"),
		"upcoming": len(upcoming),
		"negative": sum(1 for r in rows if "negative" in r["flags"]),
		"low": sum(1 for r in rows if "low" in r["flags"]),
		"high": sum(1 for r in rows if "high" in r["flags"]),
		"unused": sum(1 for r in rows if "unused" in r["flags"]),
	}

	return {
		"year": year,
		"from_date": start,
		"to_date": end,
		"today": str(today),
		"years": available_years(year),
		"department": department or "",
		"branch": branch or "",
		"departments": sorted({e.department for e in all_active() if e.department}),
		"branches": sorted({e.branch for e in all_active() if e.branch}),
		"main_types": MAIN_TYPES,
		"totals": totals,
		"by_type": by_type,
		"by_department": by_department,
		"months": monthly_trend(start, end, names),
		"on_leave": on_leave,
		"upcoming": upcoming,
		"open_applications": open_apps,
		"employees": rows,
		"assignments": recent_assignments(),
		"attention": attention(year, start, end, rows, open_apps, names),
		"can_assign": bool(frappe.has_permission("Hr assignment", "create")),
		"low_balance_days": LOW_BALANCE_DAYS,
		"high_use_percent": HIGH_USE_PERCENT,
		"upcoming_days": UPCOMING_DAYS,
	}


def all_active():
	if not getattr(frappe.local, "leave_overview_active", None):
		frappe.local.leave_overview_active = frappe.get_all(
			"Employee",
			filters={"status": "Active"},
			fields=["name", "employee_name", "department", "branch", "gender", "date_of_joining"],
		)
	return frappe.local.leave_overview_active


def get_employees(department=None, branch=None):
	return {
		e.name: e
		for e in all_active()
		if (not department or e.department == department) and (not branch or e.branch == branch)
	}


def ledger_figures(start, end):
	"""employee -> leave type -> allocated / carried / expired days of the ledger entries that overlap the period."""
	out = defaultdict(lambda: defaultdict(lambda: defaultdict(float)))
	for employee, leave_type, carry, expired, leaves in frappe.db.sql(
		"""select employee, leave_type, is_carry_forward, is_expired, sum(leaves)
		from `tabLeave Ledger Entry`
		where docstatus = 1 and transaction_type = 'Leave Allocation' and from_date <= %s and to_date >= %s
		group by employee, leave_type, is_carry_forward, is_expired""",
		(end, start),
	):
		key = "expired" if expired else ("carried" if carry else "allocated")
		out[employee][leave_type][key] += abs(flt(leaves)) if expired else flt(leaves)
	return out


def taken_figures(start, end):
	out = defaultdict(dict)
	for employee, leave_type, days in frappe.db.sql(
		"""select employee, leave_type, sum(total_leave_days) from `tabLeave Application`
		where docstatus = 1 and status = 'Approved' and from_date between %s and %s
		group by employee, leave_type""",
		(start, end),
	):
		out[employee][leave_type] = flt(days)
	return out


APP_FIELDS = """name, employee, employee_name, department, leave_type, from_date, to_date, total_leave_days,
	half_day, status, docstatus, leave_approver_name, posting_date"""


def applications(start, end, names, docstatus):
	rows = frappe.db.sql(
		f"""select {APP_FIELDS} from `tabLeave Application`
		where docstatus = %s and from_date between %s and %s order by from_date""",
		(docstatus, start, end),
		as_dict=True,
	)
	today = getdate(nowdate())
	out = []
	for r in rows:
		if r.employee not in names:
			continue
		r["waiting_days"] = max(date_diff(today, r.posting_date), 0) if r.posting_date else 0
		out.append(r)
	return out


def current_leave(start, end, names, starting=False):
	"""Approved leave that covers a day between start and end; with `starting`, leave that begins in that window."""
	condition = "from_date between %(start)s and %(end)s" if starting else "from_date <= %(end)s and to_date >= %(start)s"
	rows = frappe.db.sql(
		f"""select {APP_FIELDS} from `tabLeave Application`
		where docstatus = 1 and status = 'Approved' and {condition} order by from_date, employee_name""",
		{"start": start, "end": end},
		as_dict=True,
	)
	today = getdate(nowdate())
	out = []
	for r in rows:
		if r.employee not in names:
			continue
		r["days_left"] = date_diff(r.to_date, today) + 1
		r["starts_in"] = date_diff(r.from_date, today)
		out.append(r)
	return out


def monthly_trend(start, end, names):
	"""Days on leave per month and leave type, from Attendance (a half day counts as half)."""
	months = [{"month": m, "total": 0.0, "types": {}} for m in range(1, 13)]
	for employee, month, leave_type, days in frappe.db.sql(
		"""select employee, month(attendance_date), ifnull(leave_type, ''),
			sum(case when status = 'Half Day' then 0.5 else 1 end)
		from `tabAttendance`
		where docstatus = 1 and attendance_date between %s and %s
			and (status = 'On Leave' or (status = 'Half Day' and ifnull(leave_type, '') != ''))
		group by employee, month(attendance_date), leave_type""",
		(start, end),
	):
		if employee not in names:
			continue
		m = months[cint(month) - 1]
		key = leave_type or _("Not set")
		m["types"][key] = flt(m["types"].get(key)) + flt(days)
		m["total"] += flt(days)
	return months


def summarise_types(rows, type_names, open_apps):
	pending = defaultdict(float)
	for a in open_apps:
		if a["status"] == "Open":
			pending[a["leave_type"]] += flt(a["total_leave_days"])
	out = []
	for leave_type in type_names:
		t = {"leave_type": leave_type, "employees": 0, "allocated": 0.0, "carried": 0.0, "expired": 0.0, "taken": 0.0,
			"balance": 0.0, "takers": 0, "has_allocation": False}
		for r in rows:
			f = r["types"].get(leave_type)
			if not f:
				continue
			if f["balance"] is not None:
				t["employees"] += 1
				t["has_allocation"] = True
				t["balance"] += f["balance"]
			for key in ("allocated", "carried", "expired", "taken"):
				t[key] += f[key]
			if f["taken"]:
				t["takers"] += 1
		if not (t["employees"] or t["taken"] or pending.get(leave_type)):
			continue
		available = t["allocated"] + t["carried"] - t["expired"]
		t["used_percent"] = flt(t["taken"] * 100 / available, 1) if available else None
		t["pending"] = flt(pending.get(leave_type), 2)
		for key in ("allocated", "carried", "expired", "taken", "balance"):
			t[key] = flt(t[key], 2)
		out.append(t)
	return out


def summarise_departments(rows, on_leave_set):
	groups = {}
	for r in rows:
		g = groups.setdefault(
			r["department"] or _("No department"),
			{"department": r["department"] or _("No department"), "employees": 0, "allocated": 0.0, "taken": 0.0,
				"balance": 0.0, "on_leave": 0, "without_leave": 0, "annual_taken": 0.0, "sick_taken": 0.0},
		)
		g["employees"] += 1
		g["allocated"] += r["allocated"]
		g["taken"] += r["taken"]
		g["balance"] += r["balance"]
		g["on_leave"] += 1 if r["employee"] in on_leave_set else 0
		g["without_leave"] += 1 if "none" in r["flags"] else 0
		g["annual_taken"] += flt((r["types"].get("Annual Leave") or {}).get("taken"))
		g["sick_taken"] += flt((r["types"].get("Sick Leave") or {}).get("taken"))
	out = []
	for g in groups.values():
		g["used_percent"] = flt(g["taken"] * 100 / g["allocated"], 1) if g["allocated"] else None
		g["taken_per_employee"] = flt(g["taken"] / g["employees"], 1) if g["employees"] else 0
		for key in ("allocated", "taken", "balance", "annual_taken", "sick_taken"):
			g[key] = flt(g[key], 2)
		out.append(g)
	return sorted(out, key=lambda g: -g["taken"])


def recent_assignments():
	if not frappe.has_permission("Hr assignment", "read"):
		return []
	return frappe.get_all(
		"Hr assignment",
		fields=["name", "allocation_name", "fiscal_year", "from_date", "to_date", "status", "docstatus",
			"total_employees", "allocations_created", "allocations_skipped", "modified", "owner"],
		order_by="modified desc",
		limit=8,
	)


def available_years(selected):
	years = {cint(y) for y in frappe.db.sql_list("select distinct year(from_date) from `tabLeave Allocation` where docstatus = 1") if y}
	current = getdate(nowdate()).year
	years |= {current, current + 1, cint(selected)}
	return sorted(years, reverse=True)


def attention(year, start, end, rows, open_apps, names):
	"""Things somebody should look at. Each item: level (bad / warn / info), text, and where to go."""
	items = []

	def add(level, text, filter_key=None, route=None):
		items.append({"level": level, "text": text, "filter": filter_key, "route": route})

	without = sum(1 for r in rows if "none" in r["flags"])
	if without:
		add("bad" if without == len(rows) else "warn", _("{0} active employees have no leave allocation in {1}").format(without, year), "none")

	negative = sum(1 for r in rows if "negative" in r["flags"])
	if negative:
		add("bad", _("{0} employees have taken more days than they were allocated").format(negative), "negative")

	old = [a for a in open_apps if a["status"] == "Open" and a["waiting_days"] >= 3]
	if old:
		add("warn", _("{0} leave applications have waited 3 days or more for a decision").format(len(old)), None,
			["List", "Leave Application", {"status": "Open", "docstatus": 0}])

	unsubmitted = [a for a in open_apps if a["status"] == "Approved"]
	if unsubmitted:
		add("warn", _("{0} leave applications are marked Approved but were never submitted, so they do not count").format(len(unsubmitted)), None,
			["List", "Leave Application", {"status": "Approved", "docstatus": 0}])

	men = frappe.db.sql(
		"""select count(distinct a.employee) from `tabLeave Allocation` a join `tabEmployee` e on e.name = a.employee
		where a.docstatus = 1 and a.leave_type = 'Maternity Leave' and e.gender = 'Male'
			and a.from_date <= %s and a.to_date >= %s""",
		(end, start),
	)[0][0]
	if men:
		add("info", _("{0} male employees hold a Maternity Leave allocation in {1}").format(men, year), None,
			["List", "Leave Allocation", {"leave_type": "Maternity Leave", "docstatus": 1}])

	left = frappe.db.sql(
		"""select count(distinct a.employee) from `tabLeave Allocation` a join `tabEmployee` e on e.name = a.employee
		where a.docstatus = 1 and e.status != 'Active' and a.from_date <= %s and a.to_date >= %s""",
		(end, start),
	)[0][0]
	if left:
		add("info", _("{0} employees who are no longer active still hold leave allocations in {1}").format(left, year))

	if not frappe.db.exists("Leave Period", {"from_date": ("<=", end), "to_date": (">=", start), "is_active": 1}):
		add("warn", _("There is no active Leave Period for {0}").format(year), None, ["List", "Leave Period"])

	low = sum(1 for r in rows if "low" in r["flags"])
	if low:
		add("info", _("{0} employees have {1} days or fewer of Annual Leave left").format(low, LOW_BALANCE_DAYS), "low")

	unused = sum(1 for r in rows if "unused" in r["flags"])
	if unused:
		add("info", _("{0} employees with leave have not taken a single day in {1}").format(unused, year), "unused")

	return items


@frappe.whitelist()
def get_employee(employee: str, year: int | str | None = None):
	"""Everything about one employee's leave in the year, for the detail card."""
	check_access()
	year, start, end = period_of(year)
	emp = frappe.db.get_value(
		"Employee", employee,
		["name", "employee_name", "department", "branch", "designation", "gender", "date_of_joining", "status", "leave_approver"],
		as_dict=True,
	)
	if not emp:
		frappe.throw(_("Employee {0} not found").format(employee), frappe.DoesNotExistError)

	allocations = frappe.db.sql(
		"""select name, leave_type, from_date, to_date, new_leaves_allocated, unused_leaves, total_leaves_allocated,
			carry_forward, leave_policy_assignment, description
		from `tabLeave Allocation`
		where docstatus = 1 and employee = %s and from_date <= %s and to_date >= %s
		order by leave_type, from_date""",
		(employee, end, start),
		as_dict=True,
	)
	apps = frappe.db.sql(
		f"""select {APP_FIELDS}, description from `tabLeave Application`
		where employee = %s and from_date between %s and %s order by from_date desc""",
		(employee, start, end),
		as_dict=True,
	)
	figures = ledger_figures_for(employee, start, end)
	taken = defaultdict(float)
	for a in apps:
		if a.docstatus == 1 and a.status == "Approved":
			taken[a.leave_type] += flt(a.total_leave_days)

	balances = []
	for leave_type in sorted(set(figures) | set(taken), key=lambda t: (t not in MAIN_TYPES, t)):
		f = figures.get(leave_type)
		available = (flt(f["allocated"]) + flt(f["carried"]) - flt(f["expired"])) if f else None
		balances.append(
			{
				"leave_type": leave_type,
				"allocated": flt(f["allocated"], 2) if f else None,
				"carried": flt(f["carried"], 2) if f else 0,
				"expired": flt(f["expired"], 2) if f else 0,
				"taken": flt(taken.get(leave_type), 2),
				"balance": flt(available - taken.get(leave_type, 0), 2) if f else None,
			}
		)

	months = [0.0] * 12
	for month, days in frappe.db.sql(
		"""select month(attendance_date), sum(case when status = 'Half Day' then 0.5 else 1 end) from `tabAttendance`
		where docstatus = 1 and employee = %s and attendance_date between %s and %s
			and (status = 'On Leave' or (status = 'Half Day' and ifnull(leave_type, '') != ''))
		group by month(attendance_date)""",
		(employee, start, end),
	):
		months[cint(month) - 1] = flt(days)

	return {"employee": emp, "year": year, "balances": balances, "allocations": allocations, "applications": apps, "months": months}


def ledger_figures_for(employee, start, end):
	out = {}
	for leave_type, carry, expired, leaves in frappe.db.sql(
		"""select leave_type, is_carry_forward, is_expired, sum(leaves) from `tabLeave Ledger Entry`
		where docstatus = 1 and transaction_type = 'Leave Allocation' and employee = %s and from_date <= %s and to_date >= %s
		group by leave_type, is_carry_forward, is_expired""",
		(employee, end, start),
	):
		f = out.setdefault(leave_type, {"allocated": 0.0, "carried": 0.0, "expired": 0.0})
		key = "expired" if expired else ("carried" if carry else "allocated")
		f[key] += abs(flt(leaves)) if expired else flt(leaves)
	return out
