// Leave Overview: one read-only desk page with the whole leave picture of a year.
// Layout and look follow the Commission Payroll page (hero, cards, sections, panels).

frappe.pages["leave-overview"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({ parent: wrapper, title: __("Leave Overview"), single_column: true });
	wrapper.leave_overview = new LeaveOverview(page, wrapper);
};

frappe.pages["leave-overview"].on_page_show = function (wrapper) {
	wrapper.leave_overview && wrapper.leave_overview.load();
};

const LV_API = "rasiin_hr.rasiin_hr.page.leave_overview.leave_overview.";
const LV_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LV_COLORS = ["#3b4449", "#f19f21", "#12b886", "#7c5cc4", "#2b8fb3", "#e03131", "#8d979d"];
const LV_FILTERS = [
	["all", "All"],
	["none", "No allocation"],
	["on_leave", "On leave today"],
	["pending", "Waiting for approval"],
	["low", "Low annual balance"],
	["negative", "Over the allocation"],
	["high", "High use"],
	["unused", "No leave taken"],
];

class LeaveOverview {
	constructor(page, wrapper) {
		this.page = page;
		this.$root = $('<div class="lv-root"></div>').appendTo(page.main);
		this.args = { year: null, department: "", branch: "" };
		this.ef = { term: "", flag: "all" }; // filter of the employee table
		this.state = null;
		this.bind();
	}

	api(method, args, freeze) {
		return frappe
			.call({ method: LV_API + method, args: args || {}, freeze: !!freeze, freeze_message: freeze || undefined })
			.then((r) => r.message);
	}

	load() {
		if (!this.state) this.$root.html(`<div class="lv-empty">${__("Loading leave figures...")}</div>`);
		return this.api("get_state", this.args).then((state) => {
			this.state = state;
			this.args.year = state.year;
			this.render();
		});
	}

	// ------------------------------------------------------------ helpers

	esc(value) { return frappe.utils.escape_html(value == null ? "" : String(value)); }
	num(value, digits) {
		const v = flt(value);
		return format_number(v, null, digits != null ? digits : Number.isInteger(v) ? 0 : 2);
	}
	date(value) { return value ? frappe.datetime.str_to_user(value) : ""; }
	pct(value) { return value == null ? "–" : this.num(value, 1) + "%"; }
	bar(percent, tone) {
		const p = Math.max(0, Math.min(100, flt(percent)));
		return `<div class="lv-bar"><i class="lv-bar-${tone || "ink"}" style="width:${p}%"></i></div>`;
	}
	color(index) { return LV_COLORS[index % LV_COLORS.length]; }

	// ------------------------------------------------------------- render

	render() {
		const s = this.state;
		const t = s.totals;
		const opt = (list, selected, all) =>
			`<option value="">${all}</option>` +
			list.map((v) => `<option value="${this.esc(v)}" ${v === selected ? "selected" : ""}>${this.esc(v)}</option>`).join("");
		const b = (action, label, kind) => `<button class="lv-btn lv-btn-${kind || "light"}" data-action="${action}">${label}</button>`;

		this.$root.html(`
			<div class="lv-hero">
				<div>
					<div class="lv-eyebrow">${__("Human Resources")}</div>
					<div class="lv-period-row">
						<h2>${__("Leave Overview")}</h2>
						<select class="lv-select lv-year">${s.years.map((y) => `<option value="${y}" ${y === s.year ? "selected" : ""}>${y}</option>`).join("")}</select>
						<select class="lv-select lv-department">${opt(s.departments, s.department, __("All departments"))}</select>
						<select class="lv-select lv-branch">${opt(s.branches, s.branch, __("All branches"))}</select>
					</div>
					<div class="lv-meta">${this.date(s.from_date)} – ${this.date(s.to_date)} · ${__("{0} active employees", [t.employees])} · ${__("Today")} ${this.date(s.today)}</div>
				</div>
				<div class="lv-actions">
					${s.can_assign ? b("assign", __("Assign leave"), "primary") : ""}
					${b("applications", __("Leave applications"))}
					${b("allocations", __("Leave allocations"))}
					${b("export", __("Export to Excel"))}
					${s.can_assign ? b("settings", __("Settings")) : ""}
					${b("refresh", __("Refresh"))}
				</div>
			</div>
			${this.attention()}
			<div class="lv-cards">${this.cards()}</div>
			${this.sectionTypes()}
			<div class="lv-two">
				${this.sectionOnLeave()}
				${this.sectionWaiting()}
			</div>
			${this.sectionMonths()}
			${this.sectionDepartments()}
			<div class="lv-section lv-section-people">
				<div class="lv-section-head"><span class="lv-badge lv-badge-amber">6</span><div><h3>${__("Employees")}</h3>
					<p>${__("Allocated, taken and remaining days of every employee. Click a row for the full picture of that person.")}</p></div></div>
				<div class="lv-pf">
					<input type="text" class="lv-pf-input" placeholder="${__("Search a name, ID or department")}" value="${this.esc(this.ef.term)}">
					<div class="lv-pf-chips">${LV_FILTERS.map(([k, l]) => `<button class="lv-pf-chip" data-flag="${k}">${__(l)}</button>`).join("")}</div>
					<span class="lv-pf-count"></span>
				</div>
				<div class="lv-table-wrap lv-people"></div>
			</div>
			${this.sectionAssignments()}`);
		this.renderEmployees();
	}

	attention() {
		const items = this.state.attention || [];
		if (!items.length) return `<div class="lv-banner lv-banner-ok">${__("Nothing needs attention for this year.")}</div>`;
		return `<div class="lv-attention"><h4>${__("Needs attention")}</h4>${items
			.map((a, i) => `<button class="lv-att lv-att-${a.level}" data-action="attention" data-index="${i}" ${a.filter || a.route ? "" : "disabled"}>
				<i></i><span>${this.esc(a.text)}</span>${a.filter || a.route ? `<b>${__("Show")}</b>` : ""}</button>`)
			.join("")}</div>`;
	}

	cards() {
		const t = this.state.totals;
		const used = t.allocated ? (t.taken * 100) / t.allocated : null;
		const card = (tone, label, value, note, attrs) =>
			`<button class="lv-card lv-card-${tone}" ${attrs || ""}><span>${label}</span><b>${value}</b><small>${note}</small></button>`;
		return (
			card("blue", __("Employees with leave"), `${t.with_leave} <em>/ ${t.employees}</em>`, __("{0} have no allocation", [t.without_leave]), 'data-action="flag" data-flag="none"') +
			card("violet", __("Days allocated"), this.num(t.allocated), __("including carried forward, less expired"), 'data-action="scroll" data-target=".lv-section-types"') +
			card("amber", __("Days taken"), this.num(t.taken), used == null ? __("no allocation yet") : __("{0} of the allocation", [this.pct(used)]), 'data-action="scroll" data-target=".lv-section-months"') +
			card("green", __("Days remaining"), this.num(t.balance), __("balance of all leave types"), 'data-action="scroll" data-target=".lv-section-people"') +
			card("amber", __("On leave today"), t.on_leave, __("{0} more start within {1} days", [t.upcoming, this.state.upcoming_days]), 'data-action="flag" data-flag="on_leave"') +
			card("amber", __("Waiting for approval"), t.pending, __("open leave applications"), 'data-action="flag" data-flag="pending"') +
			card("amber", __("Low annual balance"), t.low, __("{0} days or fewer left", [this.state.low_balance_days]), 'data-action="flag" data-flag="low"') +
			card("amber", __("No leave taken"), t.unused, __("have leave, took none this year"), 'data-action="flag" data-flag="unused"')
		);
	}

	head(cls, badge, title, note, tone) {
		return `<div class="lv-section ${cls}"><div class="lv-section-head"><span class="lv-badge ${tone || ""}">${badge}</span><div><h3>${title}</h3><p>${note}</p></div></div>`;
	}

	sectionTypes() {
		const rows = this.state.by_type
			.map((t) => `<tr>
				<td><b>${this.esc(__(t.leave_type))}</b>${t.has_allocation ? "" : `<span class="lv-tag">${__("no allocation needed")}</span>`}</td>
				<td class="lv-num">${t.has_allocation ? t.employees : "–"}</td>
				<td class="lv-num">${t.has_allocation ? this.num(t.allocated) : "–"}</td>
				<td class="lv-num">${t.carried ? this.num(t.carried) : "–"}</td>
				<td class="lv-num">${t.expired ? this.num(t.expired) : "–"}</td>
				<td class="lv-num"><b>${this.num(t.taken)}</b><small>${__("{0} people", [t.takers])}</small></td>
				<td class="lv-num">${t.pending ? this.num(t.pending) : "–"}</td>
				<td class="lv-num">${t.has_allocation ? `<b>${this.num(t.balance)}</b>` : "–"}</td>
				<td class="lv-use">${t.used_percent == null ? "" : this.bar(t.used_percent, t.used_percent >= 80 ? "red" : "amber") + `<span>${this.pct(t.used_percent)}</span>`}</td>
			</tr>`)
			.join("");
		return `${this.head("lv-section-types", "1", __("By leave type"), __("What was given, what was used and what is left, for each kind of leave."))}
			<div class="lv-table-wrap"><table class="lv-table"><thead><tr>
				<th>${__("Leave type")}</th><th class="lv-num">${__("Employees")}</th><th class="lv-num">${__("Allocated")}</th>
				<th class="lv-num">${__("Carried forward")}</th><th class="lv-num">${__("Expired")}</th><th class="lv-num">${__("Taken")}</th>
				<th class="lv-num">${__("Waiting approval")}</th><th class="lv-num">${__("Remaining")}</th><th>${__("Used")}</th>
			</tr></thead><tbody>${rows || `<tr><td colspan="9" class="lv-none">${__("No leave has been allocated or taken in this year.")}</td></tr>`}</tbody></table></div></div>`;
	}

	person(a) {
		return `<button class="lv-person" data-action="employee" data-employee="${this.esc(a.employee)}"><b>${this.esc(a.employee_name)}</b><small>${this.esc(a.department || "")}</small></button>`;
	}

	sectionOnLeave() {
		const s = this.state;
		const now = s.on_leave
			.map((a) => `<tr><td>${this.person(a)}</td><td>${this.esc(__(a.leave_type))}</td>
				<td>${this.date(a.from_date)} – ${this.date(a.to_date)}<small>${__("{0} days", [this.num(a.total_leave_days)])}</small></td>
				<td class="lv-num">${a.days_left <= 1 ? __("back tomorrow") : __("{0} days left", [a.days_left])}</td></tr>`)
			.join("");
		const next = s.upcoming
			.map((a) => `<tr><td>${this.person(a)}</td><td>${this.esc(__(a.leave_type))}</td>
				<td>${this.date(a.from_date)} – ${this.date(a.to_date)}<small>${__("{0} days", [this.num(a.total_leave_days)])}</small></td>
				<td class="lv-num">${__("in {0} days", [a.starts_in])}</td></tr>`)
			.join("");
		return `${this.head("lv-section-now", "2", __("On leave today"), __("Who is away now, and who starts leave in the next {0} days.", [s.upcoming_days]))}
			<div class="lv-table-wrap lv-scroll"><table class="lv-table"><tbody>
				${now || `<tr><td class="lv-none">${__("Nobody is on leave today.")}</td></tr>`}
				${next ? `<tr class="lv-sub"><td colspan="4">${__("Starting soon")}</td></tr>${next}` : ""}
			</tbody></table></div></div>`;
	}

	sectionWaiting() {
		const open = this.state.open_applications;
		const rows = open
			.map((a) => `<tr class="${a.status === "Open" && a.waiting_days >= 3 ? "lv-late" : ""}"><td>${this.person(a)}</td>
				<td>${this.esc(__(a.leave_type))}<small>${this.date(a.from_date)} – ${this.date(a.to_date)} · ${__("{0} days", [this.num(a.total_leave_days)])}</small></td>
				<td><span class="lv-chip lv-chip-${a.status === "Open" ? "open" : a.status === "Approved" ? "draft" : "off"}">${a.status === "Approved" ? __("Approved, not submitted") : this.esc(__(a.status))}</span>
					<small>${a.waiting_days ? __("{0} days ago", [a.waiting_days]) : __("today")}${a.leave_approver_name ? " · " + this.esc(a.leave_approver_name) : ""}</small></td>
				<td class="lv-num"><button class="lv-link" data-action="open-application" data-name="${this.esc(a.name)}">${__("Open")}</button></td></tr>`)
			.join("");
		return `${this.head("lv-section-wait", "3", __("Waiting for a decision"), __("Applications that are not submitted yet. They do not reduce the balance until they are."), "lv-badge-amber")}
			<div class="lv-table-wrap lv-scroll"><table class="lv-table"><tbody>
				${rows || `<tr><td class="lv-none">${__("No application is waiting.")}</td></tr>`}
			</tbody></table></div></div>`;
	}

	sectionMonths() {
		const months = this.state.months;
		const max = Math.max(1, ...months.map((m) => m.total));
		const types = [];
		months.forEach((m) => Object.keys(m.types).forEach((k) => types.includes(k) || types.push(k)));
		types.sort((a, b) => months.reduce((n, m) => n + flt(m.types[b]) - flt(m.types[a]), 0));
		const total = months.reduce((n, m) => n + m.total, 0);
		const peak = months.reduce((a, m) => (m.total > a.total ? m : a), months[0]);
		const cols = months
			.map((m) => {
				const stack = types
					.filter((k) => m.types[k])
					.map((k) => `<i style="height:${(m.types[k] * 100) / max}%;background:${this.color(types.indexOf(k))}" title="${this.esc(__(k))}: ${this.num(m.types[k])}"></i>`)
					.join("");
				return `<div class="lv-col"><span>${m.total ? this.num(m.total) : ""}</span><div class="lv-stack">${stack}</div><em>${__(LV_MONTHS[m.month - 1])}</em></div>`;
			})
			.join("");
		const legend = types.map((k) => `<span><i style="background:${this.color(types.indexOf(k))}"></i>${this.esc(__(k))}</span>`).join("");
		return `${this.head("lv-section-months", "4", __("Leave taken month by month"), total ? __("{0} days in the year; the busiest month was {1} with {2} days.", [this.num(total), __(LV_MONTHS[peak.month - 1]), this.num(peak.total)]) : __("Days away from work, from the attendance records."))}
			${total ? `<div class="lv-chart">${cols}</div><div class="lv-legend">${legend}</div>` : `<div class="lv-none">${__("No leave days are recorded in attendance for this year.")}</div>`}</div>`;
	}

	sectionDepartments() {
		const list = this.state.by_department;
		const max = Math.max(1, ...list.map((d) => d.taken_per_employee));
		const rows = list
			.map((d) => `<tr>
				<td><button class="lv-link" data-action="department" data-department="${this.esc(d.department)}"><b>${this.esc(d.department)}</b></button></td>
				<td class="lv-num">${d.employees}${d.without_leave ? `<small class="lv-warn">${__("{0} without leave", [d.without_leave])}</small>` : ""}</td>
				<td class="lv-num">${this.num(d.allocated)}</td>
				<td class="lv-num"><b>${this.num(d.taken)}</b></td>
				<td class="lv-num">${this.num(d.annual_taken)}</td>
				<td class="lv-num">${this.num(d.sick_taken)}</td>
				<td class="lv-num">${this.num(d.balance)}</td>
				<td class="lv-num">${d.on_leave || "–"}</td>
				<td class="lv-use">${this.bar((d.taken_per_employee * 100) / max, "ink")}<span>${this.num(d.taken_per_employee, 1)}</span></td>
			</tr>`)
			.join("");
		return `${this.head("lv-section-departments", "5", __("By department"), __("Click a department to see the whole page for that department only."))}
			<div class="lv-table-wrap"><table class="lv-table"><thead><tr>
				<th>${__("Department")}</th><th class="lv-num">${__("Employees")}</th><th class="lv-num">${__("Allocated")}</th><th class="lv-num">${__("Taken")}</th>
				<th class="lv-num">${__("Annual taken")}</th><th class="lv-num">${__("Sick taken")}</th><th class="lv-num">${__("Remaining")}</th>
				<th class="lv-num">${__("On leave today")}</th><th>${__("Days taken per employee")}</th>
			</tr></thead><tbody>${rows || `<tr><td colspan="9" class="lv-none">${__("No employees.")}</td></tr>`}</tbody></table></div></div>`;
	}

	sectionAssignments() {
		const list = this.state.assignments || [];
		if (!this.state.can_assign && !list.length) return "";
		const tone = { Completed: "approved", Failed: "failed", Cancelled: "failed", Queued: "fetching", "In Progress": "fetching", Draft: "draft" };
		const rows = list
			.map((a) => `<tr><td><button class="lv-link" data-action="open-assignment" data-name="${this.esc(a.name)}"><b>${this.esc(a.allocation_name || a.name)}</b></button><small>${this.esc(a.name)}</small></td>
				<td>${this.date(a.from_date)} – ${this.date(a.to_date)}</td>
				<td><span class="lv-chip lv-chip-${tone[a.status] || "draft"}">${this.esc(__(a.status || "Draft"))}</span></td>
				<td class="lv-num">${cint(a.total_employees)}</td><td class="lv-num">${cint(a.allocations_created)}</td><td class="lv-num">${cint(a.allocations_skipped)}</td>
				<td>${frappe.datetime.prettyDate(a.modified)}<small>${this.esc(a.owner)}</small></td></tr>`)
			.join("");
		return `${this.head("lv-section-assignments", "7", __("Leave assignments"), __("The Hr assignment documents that gave out leave in bulk."))}
			<div class="lv-table-wrap"><table class="lv-table"><thead><tr>
				<th>${__("Assignment")}</th><th>${__("Period")}</th><th>${__("Status")}</th><th class="lv-num">${__("Employees")}</th>
				<th class="lv-num">${__("Allocations created")}</th><th class="lv-num">${__("Skipped")}</th><th>${__("Last change")}</th>
			</tr></thead><tbody>${rows || `<tr><td colspan="7" class="lv-none">${__("No leave has been assigned in bulk yet.")}</td></tr>`}</tbody></table></div></div>`;
	}

	// ------------------------------------------------- the employee table

	visibleEmployees() {
		const term = (this.ef.term || "").trim().toLowerCase();
		const flag = this.ef.flag;
		return this.state.employees.filter((r) => {
			if (flag !== "all" && !r.flags.includes(flag)) return false;
			if (!term) return true;
			return [r.employee_name, r.employee, r.department, r.branch].some((v) => (v || "").toLowerCase().includes(term));
		});
	}

	renderEmployees() {
		const s = this.state;
		const rows = this.visibleEmployees();
		const cell = (r, type) => {
			const f = r.types[type];
			if (!f || f.balance == null) return `<td class="lv-num lv-zero">–</td>`;
			const cls = f.balance < 0 ? "lv-neg" : "";
			return `<td class="lv-num ${cls}"><b>${this.num(f.balance)}</b><small>${this.num(f.taken)} ${__("of")} ${this.num(f.allocated + f.carried - f.expired)}</small></td>`;
		};
		const other = (r) => {
			let taken = 0;
			Object.keys(r.types).forEach((k) => { if (!s.main_types.includes(k)) taken += r.types[k].taken; });
			return taken;
		};
		const tags = { none: __("No allocation"), on_leave: __("On leave"), pending: __("Waiting"), negative: __("Over"), low: __("Low") };
		const body = rows
			.map((r) => `<tr class="lv-emp" data-action="employee" data-employee="${this.esc(r.employee)}">
				<td><b>${this.esc(r.employee_name)}</b>${r.flags.filter((f) => tags[f]).map((f) => `<span class="lv-flag lv-flag-${f}">${tags[f]}</span>`).join("")}
					<small>${this.esc(r.employee)} · ${this.esc(r.department || __("No department"))}</small></td>
				${s.main_types.map((t) => cell(r, t)).join("")}
				<td class="lv-num">${other(r) ? this.num(other(r)) : `<span class="lv-zero">–</span>`}</td>
				<td class="lv-num lv-col-taken"><b>${this.num(r.taken)}</b></td>
				<td class="lv-num lv-col-balance"><b>${this.num(r.balance)}</b></td>
				<td>${r.last_leave ? this.date(r.last_leave) : `<span class="lv-zero">${__("never")}</span>`}</td>
			</tr>`)
			.join("");
		this.$root.find(".lv-people").html(`<table class="lv-table lv-people-table"><thead><tr>
				<th>${__("Employee")}</th>
				${s.main_types.map((t) => `<th class="lv-num">${this.esc(__(t))}<small>${__("left · taken of given")}</small></th>`).join("")}
				<th class="lv-num">${__("Other taken")}</th><th class="lv-num lv-col-taken">${__("Total taken")}</th>
				<th class="lv-num lv-col-balance">${__("Total left")}</th><th>${__("Last leave ended")}</th>
			</tr></thead><tbody>${body || `<tr><td colspan="${s.main_types.length + 5}" class="lv-none">${__("No employee matches.")}</td></tr>`}</tbody></table>`);
		this.$root.find(".lv-pf-chip").each((i, el) => $(el).toggleClass("lv-pf-on", el.dataset.flag === this.ef.flag));
		this.$root.find(".lv-pf-count").text(__("{0} of {1} employees", [rows.length, s.employees.length]));
	}

	setFlag(flag) {
		this.ef.flag = flag;
		this.renderEmployees();
		const el = this.$root.find(".lv-section-people")[0];
		el && el.scrollIntoView({ behavior: "smooth", block: "start" });
	}

	// ------------------------------------------------------ one employee

	showEmployee(employee) {
		this.api("get_employee", { employee, year: this.state.year }, __("Loading...")).then((d) => {
			const e = d.employee;
			const max = Math.max(1, ...d.months);
			const balances = d.balances
				.map((b) => {
					const given = b.allocated == null ? null : b.allocated + b.carried - b.expired;
					const used = given ? (b.taken * 100) / given : null;
					return `<tr><td><b>${this.esc(__(b.leave_type))}</b></td>
						<td class="lv-num">${b.allocated == null ? "–" : this.num(b.allocated)}</td><td class="lv-num">${b.carried ? this.num(b.carried) : "–"}</td>
						<td class="lv-num">${b.expired ? this.num(b.expired) : "–"}</td><td class="lv-num">${this.num(b.taken)}</td>
						<td class="lv-num ${b.balance != null && b.balance < 0 ? "lv-neg" : ""}"><b>${b.balance == null ? "–" : this.num(b.balance)}</b></td>
						<td class="lv-use">${used == null ? "" : this.bar(used, used >= 80 ? "red" : "amber") + `<span>${this.pct(used)}</span>`}</td></tr>`;
				})
				.join("");
			const status = (a) => (a.docstatus === 2 ? "Cancelled" : a.docstatus === 0 && a.status === "Approved" ? "Approved, not submitted" : a.status);
			const apps = d.applications
				.map((a) => `<tr><td>${this.date(a.from_date)} – ${this.date(a.to_date)}</td><td>${this.esc(__(a.leave_type))}</td>
					<td class="lv-num">${this.num(a.total_leave_days)}</td><td>${this.esc(__(status(a)))}</td>
					<td>${this.esc(a.description || "")}</td><td><a href="/desk/leave-application/${encodeURIComponent(a.name)}">${this.esc(a.name)}</a></td></tr>`)
				.join("");
			const allocs = d.allocations
				.map((a) => `<tr><td>${this.esc(__(a.leave_type))}</td><td>${this.date(a.from_date)} – ${this.date(a.to_date)}</td>
					<td class="lv-num">${this.num(a.new_leaves_allocated)}</td><td class="lv-num">${a.unused_leaves ? this.num(a.unused_leaves) : "–"}</td>
					<td class="lv-num"><b>${this.num(a.total_leaves_allocated)}</b></td>
					<td>${a.leave_policy_assignment ? __("Leave policy") : (a.description || "").startsWith("Hr assignment") ? __("Hr assignment") : __("By hand")}</td>
					<td><a href="/desk/leave-allocation/${encodeURIComponent(a.name)}">${this.esc(a.name)}</a></td></tr>`)
				.join("");
			const chart = d.months
				.map((v, i) => `<div class="lv-col"><span>${v ? this.num(v) : ""}</span><div class="lv-stack"><i style="height:${(v * 100) / max}%;background:#f19f21"></i></div><em>${__(LV_MONTHS[i])}</em></div>`)
				.join("");
			const dialog = new frappe.ui.Dialog({ title: `${e.employee_name} · ${d.year}`, size: "extra-large" });
			dialog.$body.html(`<div class="lv-root lv-detail">
				<div class="lv-detail-head">
					<div><b>${this.esc(e.employee_name)}</b><small>${this.esc(e.name)} · ${this.esc(e.designation || "")} · ${this.esc(e.department || __("No department"))} · ${this.esc(e.branch || "")}</small></div>
					<div><small>${__("Joined")} ${this.date(e.date_of_joining) || "–"} · ${this.esc(__(e.gender || ""))} · ${this.esc(__(e.status))}</small>
						<a class="lv-btn lv-btn-search" href="/desk/employee/${encodeURIComponent(e.name)}">${__("Open employee")}</a></div>
				</div>
				<h4>${__("Balance by leave type")}</h4>
				<table class="lv-table"><thead><tr><th>${__("Leave type")}</th><th class="lv-num">${__("Allocated")}</th><th class="lv-num">${__("Carried forward")}</th>
					<th class="lv-num">${__("Expired")}</th><th class="lv-num">${__("Taken")}</th><th class="lv-num">${__("Remaining")}</th><th>${__("Used")}</th></tr></thead>
					<tbody>${balances || `<tr><td colspan="7" class="lv-none">${__("No leave allocated or taken in this year.")}</td></tr>`}</tbody></table>
				<h4>${__("Days away, month by month")}</h4>
				<div class="lv-chart lv-chart-small">${chart}</div>
				<h4>${__("Leave applications")} (${d.applications.length})</h4>
				<div class="lv-scroll"><table class="lv-table"><thead><tr><th>${__("Dates")}</th><th>${__("Leave type")}</th><th class="lv-num">${__("Days")}</th><th>${__("Status")}</th><th>${__("Reason")}</th><th></th></tr></thead>
					<tbody>${apps || `<tr><td colspan="6" class="lv-none">${__("No application in this year.")}</td></tr>`}</tbody></table></div>
				<h4>${__("Leave allocations")} (${d.allocations.length})</h4>
				<div class="lv-scroll"><table class="lv-table"><thead><tr><th>${__("Leave type")}</th><th>${__("Period")}</th><th class="lv-num">${__("New days")}</th><th class="lv-num">${__("Carried")}</th>
					<th class="lv-num">${__("Total")}</th><th>${__("Given by")}</th><th></th></tr></thead>
					<tbody>${allocs || `<tr><td colspan="7" class="lv-none">${__("No allocation in this year.")}</td></tr>`}</tbody></table></div>
			</div>`);
			dialog.show();
		});
	}

	exportEmployees() {
		const s = this.state;
		const head = [__("Employee ID"), __("Employee"), __("Department"), __("Branch")];
		s.main_types.forEach((t) => head.push(`${__(t)} ${__("given")}`, `${__(t)} ${__("taken")}`, `${__(t)} ${__("left")}`));
		head.push(__("Total taken"), __("Total left"), __("Last leave ended"));
		const data = [head];
		this.visibleEmployees().forEach((r) => {
			const row = [r.employee, r.employee_name, r.department, r.branch];
			s.main_types.forEach((t) => {
				const f = r.types[t];
				if (!f || f.balance == null) row.push("", f ? f.taken : "", "");
				else row.push(f.allocated + f.carried - f.expired, f.taken, f.balance);
			});
			row.push(r.taken, r.balance, r.last_leave || "");
			data.push(row);
		});
		frappe.tools.downloadify(data, null, `Leave Overview ${s.year}`);
	}

	// ------------------------------------------------------------- events

	bind() {
		const root = this.$root;
		root.on("change", ".lv-year", (e) => { this.args.year = e.target.value; this.load(); });
		root.on("change", ".lv-department", (e) => { this.args.department = e.target.value; this.load(); });
		root.on("change", ".lv-branch", (e) => { this.args.branch = e.target.value; this.load(); });
		root.on("input", ".lv-pf-input", frappe.utils.debounce((e) => { this.ef.term = e.target.value; this.renderEmployees(); }, 200));
		root.on("click", ".lv-pf-chip", (e) => { this.ef.flag = e.currentTarget.dataset.flag; this.renderEmployees(); });
		root.on("click", "[data-action]", (e) => {
			const el = e.currentTarget;
			const s = this.state;
			const period = { from_date: ["between", [s.from_date, s.to_date]] };
			e.stopPropagation();
			switch (el.dataset.action) {
				case "refresh": return this.load();
				case "assign": return frappe.new_doc("Hr assignment");
				case "settings": return frappe.set_route("Form", "Hr Assignment Settings");
				case "applications": return frappe.set_route("List", "Leave Application", period);
				case "allocations": return frappe.set_route("List", "Leave Allocation", { docstatus: 1 });
				case "export": return this.exportEmployees();
				case "flag": return this.setFlag(el.dataset.flag);
				case "scroll": { const t = root.find(el.dataset.target)[0]; return t && t.scrollIntoView({ behavior: "smooth", block: "start" }); }
				case "employee": return this.showEmployee(el.dataset.employee);
				case "department": this.args.department = el.dataset.department === __("No department") ? "" : el.dataset.department; return this.load();
				case "open-application": return frappe.set_route("Form", "Leave Application", el.dataset.name);
				case "open-assignment": return frappe.set_route("Form", "Hr assignment", el.dataset.name);
				case "attention": {
					const a = s.attention[cint(el.dataset.index)];
					if (a.filter) return this.setFlag(a.filter);
					if (a.route) return frappe.set_route(...a.route);
				}
			}
		});
	}
}
