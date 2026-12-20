// Commission Payroll: one desk page for the monthly doctor commission.
// Section 1 = copy of Doctors Net Commission, section 2 = rule-based and manual
// commissions. Both adjustable, one grand total, then approve to payroll.

frappe.pages["commission-payroll"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({ parent: wrapper, title: __("Commission Payroll"), single_column: true });
	wrapper.commission_payroll = new CommissionPayroll(page, wrapper);
};

frappe.pages["commission-payroll"].on_page_show = function (wrapper) {
	wrapper.commission_payroll && wrapper.commission_payroll.load();
};

const CP_API = "rasiin_hr.rasiin_hr.page.commission_payroll.commission_payroll.";

class CommissionPayroll {
	constructor(page, wrapper) {
		this.page = page;
		this.$root = $('<div class="cp-root"></div>').appendTo(page.main);
		this.state = null;
		this.current = null;
		this.pf = { term: "", kind: "all" }; // filter of the Payable per person table
		this.queue = Promise.resolve();
		this.bind();
		frappe.realtime.on("doctor_commission_sheet_fetched", (data) => {
			if (this.current && data.sheet === this.current) this.load();
		});
	}

	api(method, args, freeze) {
		return frappe
			.call({ method: CP_API + method, args: args || {}, freeze: !!freeze, freeze_message: freeze || undefined })
			.then((r) => r.message);
	}

	load(sheet) {
		if (sheet) this.current = sheet;
		return this.api("get_state", { sheet: this.current }).then((state) => {
			this.state = state;
			this.current = state.sheet ? state.sheet.name : null;
			this.render();
		});
	}

	// ------------------------------------------------------------ helpers

	get sheet() { return this.state && this.state.sheet; }
	get editable() { return this.sheet && this.sheet.docstatus === 0 && this.sheet.fetch_status !== "Fetching"; }
	money(value) { return format_currency(flt(value), this.state.currency, 2); }
	esc(value) { return frappe.utils.escape_html(value == null ? "" : String(value)); }
	period(s) { return `${frappe.datetime.str_to_user(s.from_date)} – ${frappe.datetime.str_to_user(s.to_date)}`; }

	status(s) {
		if (s.docstatus === 1) return ["approved", __("Approved")];
		if (s.docstatus === 2) return ["cancelled", __("Cancelled")];
		if (s.fetch_status === "Fetching") return ["fetching", __("Fetching figures")];
		if (s.fetch_status === "Failed") return ["failed", __("Fetch failed")];
		if (s.fetch_status === "Fetched") return ["draft", __("Draft")];
		return ["empty", __("Not fetched")];
	}

	// ------------------------------------------------------------- render

	render() {
		clearInterval(this.timer);
		const s = this.sheet;
		if (!s) {
			this.$root.html(`
				<div class="cp-hero"><div><div class="cp-eyebrow">${__("Payroll")}</div>
				<h2>${__("Commission Payroll")}</h2></div></div>
				<div class="cp-empty"><p>${__("No commission period has been started yet.")}</p>
				<button class="cp-btn cp-btn-primary" data-action="new">${__("Start a period")}</button></div>`);
			return;
		}
		const [cls, label] = this.status(s);
		const options = this.state.sheets
			.map((o) => {
				const [, l] = this.status(o);
				return `<option value="${this.esc(o.name)}" ${o.name === s.name ? "selected" : ""}>${this.period(o)} · ${l}</option>`;
			})
			.join("");

		this.$root.html(`
			<div class="cp-hero">
				<div>
					<div class="cp-eyebrow">${__("Payroll period")}</div>
					<div class="cp-period-row">
						<select class="cp-period">${options}</select>
						<span class="cp-chip cp-chip-${cls}">${label}</span>
						${(s.compare_options || []).length > 1 ? `<label class="cp-compare" title="${__("Which earlier period the Last month figures, the Change column and the What changed note compare with. It never changes what is paid.")}">${__("Compare with")}
							<select class="cp-compare-select">${s.compare_options.map((o) => `<option value="${this.esc(o.value)}" ${o.value === s.previous.choice ? "selected" : ""}>${this.esc(o.label)}</option>`).join("")}</select></label>` : ""}
					</div>
					<div class="cp-meta">${__("Payroll date")} ${frappe.datetime.str_to_user(s.posting_date)}
						${s.last_fetched_on ? " · " + __("Figures fetched") + " " + frappe.datetime.prettyDate(s.last_fetched_on) : ""}</div>
				</div>
				<div class="cp-actions">${this.buttons()}</div>
			</div>
			${this.banner()}
			<div class="cp-cards"></div>
			<div class="cp-search">
				<input type="text" class="cp-search-input" placeholder="${__("Search a doctor, employee, ID, source or remark")}" value="${this.esc(this.term || "")}">
				<button class="cp-btn cp-btn-search" data-action="search">${__("Search")}</button>
				<button class="cp-btn cp-btn-moved" data-action="kpi" data-kpi="moved" title="${__("Show only rows that changed by {0}% or more against the compared period", [25])}" hidden></button>
				<button class="cp-btn cp-btn-clear" data-action="clear">${__("Clear")}</button>
				<span class="cp-search-count"></span>
				<div class="cp-problems"></div>
			</div>
			${this.section("doctors", "1", __("Doctors Net Commission"), __("Copied from the Doctors Net Commission report. Adjust any doctor on the right."))}
			${this.section("others", "2", __("Other Commissions"), __("Worked out from the commission rules, plus anything you add by hand."))}
			<div class="cp-bottom">
				<div class="cp-panel cp-people"></div>
			</div>`);
		this.renderSummary();
		this.applySearch();
		if (s.fetch_status === "Fetching" && s.docstatus === 0) this.poll();
	}

	buttons() {
		const s = this.sheet;
		const manager = this.state.is_manager;
		const b = (action, label, kind) => `<button class="cp-btn cp-btn-${kind || "light"}" data-action="${action}">${label}</button>`;
		let html = "";
		if (s.docstatus === 0 && s.fetch_status !== "Fetching") {
			html += b("fetch", s.fetch_status === "Fetched" ? __("Refresh figures") : __("Fetch figures"));
			html += b("copy", __("Copy last month's adjustments"));
			if (manager) html += b("approve", __("Approve to payroll"), "primary");
		}
		if (s.docstatus === 1) {
			html += b("salaries", __("View {0} additional salaries", [s.additional_salaries]));
			if (manager) html += b("cancel", __("Cancel approval"), "danger");
		}
		if (s.docstatus === 2 && manager) html += b("reopen", __("Reopen as new draft"), "primary");
		html += b("history", __("History"));
		html += b("export", __("Export to Excel"));
		html += b("rules", __("Commission rules"));
		html += b("new", __("New period"));
		if (s.docstatus === 0 && manager && s.fetch_status !== "Fetching") html += b("delete", __("Delete draft"), "ghost");
		return html;
	}

	banner() {
		const s = this.sheet;
		if (s.docstatus !== 0) return "";
		if (s.fetch_status === "Fetching") {
			return `<div class="cp-banner cp-banner-info"><span class="cp-spinner"></span>
				${__("Fetching figures from the reports. This takes a few minutes; the page updates by itself.")}</div>`;
		}
		if (s.fetch_status === "Failed") {
			return `<div class="cp-banner cp-banner-bad">${__("The last fetch did not finish. Press Fetch figures to try again.")}</div>`;
		}
		if (s.fetch_status === "Fetched" && s.fetch_error) {
			return `<div class="cp-banner cp-banner-info">${__("The last refresh did not finish, so these are the figures fetched {0}. Press Refresh figures to try again.", [frappe.datetime.prettyDate(s.last_fetched_on)])}</div>`;
		}
		return "";
	}

	section(key, number, title, hint) {
		const s = this.sheet;
		// highest amount first; removed rows sink to the bottom. Sorted only on a full redraw,
		// so a row does not jump away while its amount is being typed.
		const rows = [...s[key]].sort((x, y) =>
			(x.excluded ? 1 : 0) - (y.excluded ? 1 : 0) ||
			(this.kind(x) ? 1 : 0) - (this.kind(y) ? 1 : 0) ||
			flt(y.final_amount) - flt(x.final_amount) ||
			flt(y.system_amount) - flt(x.system_amount));
		const doctors = key === "doctors";
		const head = doctors
			? `<th>${__("Doctor")}</th><th>${__("Pay to")}</th><th class="cp-num">${__("Rate")}</th>`
			: `<th>${__("Pay to")}</th><th>${__("Source")}</th><th>${__("Calculation")}</th>`;
		const body = rows.length
			? rows.map((row) => this.row(key, row)).join("")
			: `<tr><td colspan="9" class="cp-none">${
				s.fetch_status === "Fetched" ? __("Nothing here for this period.") : __("Fetch the figures to fill this section.")}</td></tr>`;
		return `
			<div class="cp-section cp-section-${key}">
				<div class="cp-section-head">
					<span class="cp-badge">${number}</span>
					<div><h3>${title}</h3><p>${hint}</p></div>
					${this.editable ? `<button class="cp-btn cp-btn-light cp-add" data-action="add" data-table="${key}">+ ${doctors ? __("Add doctor") : __("Add row")}</button>` : ""}
				</div>
				<div class="cp-table-wrap"><table class="cp-table">
					<thead><tr>${head}
						<th class="cp-num">${__("System amount")}</th><th class="cp-num">${__("Adjust +/−")}<span class="cp-help" title="${__("Type an amount to add or take off, or type the Final amount directly: both do the same thing. Once you change a row, its Final amount stays as you set it, even if the figures are refreshed. Unlock a row first.")}">?</span></th>
						<th class="cp-center">${__("Lock")}<span class="cp-help" title="${__("A locked row cannot be changed and keeps its amount, including any adjustment. Click the padlock to unlock a row, adjust it, then lock it again.")}">?</span></th><th class="cp-num">${__("Final amount")}</th>
						<th>${__("Remark")}</th><th></th></tr></thead>
					<tbody>${body}</tbody>
					<tfoot><tr><td colspan="3" data-total-label="${key}">${__("Section total")}</td>
						<td class="cp-num" data-total="${key}-system"></td><td class="cp-num" data-total="${key}-adjustment"></td>
						<td></td><td class="cp-num" data-total="${key}-final"></td><td colspan="2"></td></tr></tfoot>
				</table></div>
			</div>`;
	}

	row(key, row) {
		const removed = !!row.excluded;
		const ro = this.editable && !removed ? "" : "disabled";
		const locked = !!row.locked;
		const edit = this.editable && !removed && !locked ? "" : "disabled";
		const doctors = key === "doctors";
		const hay = [row.practitioner, row.employee, row.employee_name, row.source, row.remark]
			.concat((row.shares || []).map((sh) => `${sh.employee} ${sh.employee_name}`)).filter(Boolean).join(" ").toLowerCase();
		const manual = doctors ? !!row.not_in_report : !row.rule;
		const adjusted = !removed && (!!row.fixed_final || flt(row.adjustment) !== 0);
		const shares = row.shares || [];
		// HR changed the shares for this period: they differ from the sharing rule
		const custom = row.split_custom ? `<span class="cp-split-tag cp-split-custom" title="${__("Normal shares: {0}. The next period goes back to them.", [(row.rule_shares || []).map((sh) => `${sh.employee_name} ${flt(sh.percent)}%`).join(", ")])}">${__("differs from rule this month")}</span>` : "";
		const payTo = shares.length
			? `<span class="cp-split-tag">${__("Split {0} ways", [shares.length])}</span>${custom}${shares.map((sh) => `<span class="cp-share"><span class="cp-share-name">${this.esc(sh.employee_name)}</span><span class="cp-pct">${flt(sh.percent)}%</span><b>${this.money(sh.amount)}</b></span>`).join("")}`
			: row.employee
			? `${custom}<span class="cp-emp">${this.esc(row.employee_name || row.employee)}</span><small>${this.esc(row.employee)}</small>`
			: `<span class="cp-missing">${__("Choose employee")}</span>`;
		const payCell = `<td><button class="cp-pay" data-action="employee" ${ro}>${payTo}</button></td>`;
		let lead;
		if (doctors) {
			lead = `<td><b>${this.esc(row.practitioner)}</b>${row.not_in_report ? `<small class="cp-tag">${__("not in report")}</small>` : ""}</td>
				${payCell}<td class="cp-num cp-rate">${flt(row.commission_percent) ? flt(row.commission_percent, 2) + "%" : ""}<button
					class="cp-info" data-action="rates" title="${__("Average rate. Click to see the rate of each item group.")}" aria-label="${__("Show item group rates")}">i</button></td>`;
		} else {
			lead = `${payCell}
				<td>${row.rule ? this.esc(row.source) + (this.kind(row) ? `<span class="cp-kind" title="${this.kind(row)[1]}">${this.kind(row)[0]}</span>` : "") : `<input class="cp-in cp-text" data-field="source" value="${this.esc(row.source)}" placeholder="${__("Reason")}" ${edit}>`}</td>
				<td class="cp-calc">${this.esc(row.calculation) || (row.rule ? "" : `<span class="cp-tag">${__("manual")}</span>`)}<button
					class="cp-info" data-action="build" title="${__("Click to see how this amount is built.")}" aria-label="${__("Show how this amount is built")}">i</button></td>`;
		}
		let action = "";
		if (this.editable) {
			action = removed
				? `<button class="cp-row-btn cp-restore" data-action="restore" title="${__("Restore this row")}" aria-label="${__("Restore this row")}">↺</button>`
				: `<button class="cp-row-btn cp-remove" data-action="remove" title="${__("Remove from this period")}" aria-label="${__("Remove from this period")}">${frappe.utils.icon("delete", "sm")}</button>`;
		} else if (removed) {
			action = `<span class="cp-tag">${__("removed")}</span>`;
		}
		return `<tr data-table="${key}" data-row="${this.esc(row.name)}" data-search="${this.esc(hay)}" class="${adjusted ? "cp-adjusted" : ""} ${this.moved(row) ? "cp-moved" : ""} ${removed ? "cp-removed" : ""}">
			${lead}
			<td class="cp-num cp-system">${this.money(row.system_amount)}</td>
			<td class="cp-num"><input type="number" step="0.01" class="cp-in cp-amt" data-field="adjustment" value="${flt(row.adjustment).toFixed(2)}" ${edit}></td>
			<td class="cp-center"><label class="cp-lock">
				<input type="checkbox" data-field="locked" ${locked ? "checked" : ""} ${ro}>
				<span class="cp-lock-on" title="${__("Locked: this row cannot be changed. Click to unlock.")}">${frappe.utils.icon("lock", "sm")}</span>
				<span class="cp-lock-off" title="${__("Unlocked: this row can be adjusted. Click to lock.")}">${frappe.utils.icon("unlock", "sm")}</span>
			</label></td>
			<td class="cp-num"><input type="number" step="0.01" class="cp-in cp-amt cp-final" data-field="final_amount" value="${flt(row.final_amount).toFixed(2)}" ${edit}><small class="cp-set" ${flt(row.prior_system_amount) && !removed ? "" : "hidden"} title="${__("The report figure changed after you adjusted this row. The final amount was kept. Check it is still right.")}">${__("figure changed, was {0}", [this.money(row.prior_system_amount)])}</small>${this.prevNote(row)}</td>
			<td><input class="cp-in cp-text" data-field="remark" value="${this.esc(row.remark)}" placeholder="${adjusted ? __("Why?") : ""}" ${edit}></td>
			<td class="cp-center">${action}</td>
		</tr>`;
	}

	// cards, totals, people and problems: redrawn after every change without touching the inputs
	renderSummary() {
		const s = this.sheet;
		const adjustedCount = s.doctors.concat(s.others).filter((r) => r.excluded || r.fixed_final || flt(r.adjustment) !== 0).length;
		const card = (cls, label, value, note, kpi, hint) => `<button type="button" class="cp-card cp-card-${cls} ${this.kpi === kpi ? "cp-card-on" : ""}"
			data-action="kpi" data-kpi="${kpi}" title="${hint}"><span>${label}</span><b>${value}</b><small>${note}</small></button>`;
		this.$root.find(".cp-cards").html(
			card("blue", __("Doctors Net Commission"), this.money(s.doctors_final_total), __("{0} doctors", [s.doctors.filter((r) => !r.excluded).length]), "doctors", __("Show only the doctors in section 1")) +
			card("violet", __("Other Commissions"), this.money(s.other_final_total), __("{0} rows", [s.others.filter((r) => !r.excluded).length]), "others", __("Show only the people in section 2")) +
			card("amber", __("Adjustments"), this.money(s.total_adjustment), __("{0} changed rows · system total {1}", [adjustedCount, this.money(s.total_system_amount)]), "adjusted", __("Show only the rows that were adjusted or removed")) +
			card("green", __("Grand Total Payable"), this.money(s.grand_total), __("{0} people", [s.people.filter((p) => p.employee && p.total > 0).length]), "all", __("Show everyone"))
		);
		const totals = {
			"doctors-system": s.doctors_system_total, "doctors-adjustment": s.doctors_adjustment_total, "doctors-final": s.doctors_final_total,
			"others-system": s.other_system_total, "others-adjustment": s.other_adjustment_total, "others-final": s.other_final_total,
		};
		Object.keys(totals).forEach((k) => this.$root.find(`[data-total="${k}"]`).text(this.money(totals[k])));
		this.sectionTotals = totals;
		this.shownTotals();

		const prev = s.previous || {};
		const hasPrev = !!prev.source;
		const onSheet = new Set(s.people.map((p) => p.employee));
		const prevTotal = hasPrev ? Object.values(prev.people).reduce((a, v) => a + flt(v), 0) : 0;
		const dropped = hasPrev ? Object.keys(prev.people).filter((e) => !onSheet.has(e)).reduce((a, e) => a + flt(prev.people[e]), 0) : 0;
		const prevCells = (p) => {
			if (!hasPrev) return "";
			const before = flt(prev.people[p.employee]);
			const c = this.delta(p.total, before);
			const dir = c.diff > 0 ? "cp-up" : c.diff < 0 ? "cp-down" : "";
			return `<td class="cp-num cp-col-last">${before ? this.money(before) : "–"}</td><td class="cp-num cp-col-change ${dir} ${c.big ? "cp-change-big" : ""}">${c.text}</td>`;
		};
		// people paid last month who have no row this period: greyed, with a button to add them
		const missingList = hasPrev ? prev.missing || [] : [];
		const missing = missingList.length ? `<tr class="cp-missing-head"><td colspan="6">${__("Paid {0} but not on this period", [this.then()])} · ${this.money(missingList.reduce((t, m) => t + flt(m.amount), 0))}
				<span>${__("Add puts the person in section 2 with a zero amount for you to fill in. Nothing is paid until you type an amount.")}</span></td></tr>` +
			missingList.map((m) => `<tr class="cp-missing-row" data-pfmissing="1" data-before="${flt(m.amount)}" data-name="${this.esc(`${m.employee_name} ${m.employee}`.toLowerCase())}"><td>${this.esc(m.employee_name)} <small>${this.esc(m.employee)}</small></td>
				<td class="cp-num">–</td><td class="cp-num">–</td>
				<td class="cp-num">${this.editable ? `<button class="cp-btn cp-btn-add-missing" data-action="addmissing" data-employee="${this.esc(m.employee)}">+ ${__("Add")}</button>` : "–"}</td>
				<td class="cp-num cp-col-last">${this.money(m.amount)}</td><td class="cp-num cp-col-change">${__("not on this period")}</td></tr>`).join("") : "";
		// the pay card opens as an extra line right under the chosen person
		const cardRow = `<tr class="cp-card-row" data-pfcard="1"><td colspan="6"><div class="cp-person-card" hidden></div></td></tr>`;
		this.cardRow = cardRow;
		const people = s.people
			.map((p) => `<tr class="${p.total < 0 ? "cp-neg" : ""} ${p.employee ? "cp-person" : ""} ${p.employee && this.card === p.employee ? "cp-person-on" : ""}"
				data-pf="1" data-name="${this.esc(`${p.employee_name || ""} ${p.employee || ""} ${(p.unassigned || []).join(" ")}`.toLowerCase())}"
				data-doctors="${flt(p.doctors)}" data-others="${flt(p.others)}" data-total="${flt(p.total)}" data-before="${hasPrev ? flt(prev.people[p.employee]) : 0}"
				data-kind="${p.doctors && p.others ? "both" : p.doctors ? "doctors" : "others"}" data-shared="${p.shared ? 1 : 0}" data-big="${hasPrev && this.delta(p.total, flt(prev.people[p.employee])).big ? 1 : 0}"
				${p.employee ? `data-action="person" data-employee="${this.esc(p.employee)}" title="${__("Click to see this person's pay summary. Click again to close it.")}"` : ""}>
				<td>${p.employee ? `${this.esc(p.employee_name)} <small>${this.esc(p.employee)}</small>` : `<span class="cp-missing">${__("No employee chosen")}: ${this.esc(p.unassigned.join(", "))}</span>`}</td>
				<td class="cp-num cp-col-doctors ${p.doctors ? "" : "cp-zero"}">${this.money(p.doctors)}${p.shared ? `<span class="cp-split-dot" title="${__("Includes a share of a split doctor record")}">◔</span>` : ""}</td>
				<td class="cp-num cp-col-others ${p.others ? "" : "cp-zero"}">${this.money(p.others)}</td>
				<td class="cp-num cp-col-pay"><b>${this.money(p.total)}</b></td>${prevCells(p)}</tr>${p.employee && this.card === p.employee ? cardRow : ""}`)
			.join("");
		this.$root.find(".cp-people").html(`
			<div class="cp-people-head">
				<span class="cp-badge">3</span>
				<div><h3>${__("Payable per person")}</h3><p>${__("What goes to payroll for each person, both sections added together. Click a name for that person's pay summary.")}</p></div>
				<div class="cp-people-total"><span>${__("{0} people", [s.people.filter((p) => p.employee && p.total > 0).length])}</span><b>${this.money(s.grand_total)}</b></div>
			</div>
			<div class="cp-pf">
				<input type="text" class="cp-pf-input" placeholder="${__("Search a person in this table…")}" value="${this.esc(this.pf.term)}">
				<div class="cp-pf-chips">${[["all", __("Everyone")], ["doctors", __("Doctors only")], ["others", __("Other only")], ["both", __("Both sections")], ["shared", __("Shared")]]
					.concat(hasPrev ? [["big", __("Big changes")]] : [])
					.map(([k, l]) => `<button type="button" class="cp-pf-chip ${this.pf.kind === k ? "cp-pf-on" : ""}" data-pfkind="${k}">${l}</button>`).join("")}</div>
				<span class="cp-pf-count"></span>
			</div>
			<table class="cp-table cp-table-plain cp-people-table"><thead><tr><th>${__("Person")}</th><th class="cp-num cp-col-doctors">${__("Doctors")}</th>
				<th class="cp-num cp-col-others">${__("Other")}</th><th class="cp-num cp-col-pay">${__("Payable")}</th>${hasPrev ? `<th class="cp-num cp-col-last">${prev.auto ? __("Last month") : __("Compared period")}</th><th class="cp-num cp-col-change">${__("Change")}</th>` : ""}</tr></thead>
				<tbody>${people || `<tr><td colspan="6" class="cp-none">${__("Nothing to pay yet.")}</td></tr>`}${missing}</tbody>
				<tfoot><tr class="cp-pf-foot"><td class="cp-pf-label">${__("Grand total")}</td><td class="cp-num cp-col-doctors">${this.money(s.doctors_final_total)}</td><td class="cp-num cp-col-others">${this.money(s.other_final_total)}</td><td class="cp-num cp-col-pay">${this.money(s.grand_total)}</td>${hasPrev ? `<td class="cp-num cp-col-last">${this.money(prevTotal)}</td><td class="cp-num cp-col-change">${this.delta(s.grand_total, prevTotal).text}</td>` : ""}</tr></tfoot></table>
			${hasPrev ? `<p class="cp-prev-src">${prev.source === "sheet" ? __("{2} = the approved period {0} – {1}.", [frappe.datetime.str_to_user(prev.from_date), frappe.datetime.str_to_user(prev.to_date), prev.auto ? __("Last month") : __("Compared period")]) : __("{2} = what commission payroll paid each person between {0} and {1}.", [frappe.datetime.str_to_user(prev.from_date), frappe.datetime.str_to_user(prev.to_date), prev.auto ? __("Last month") : __("Compared period")])}</p>` : ""}

			${hasPrev ? this.explain(s, prev, prevTotal, missingList) : ""}`);

		this.applyPeopleFilter();

		// approval status: one pill at the right end of the search row
		let status;
		if (s.docstatus === 1) {
			status = `<span class="cp-status cp-status-ok" title="${__("{0} additional salaries were created and will be picked up by the payroll run.", [s.additional_salaries])}">✓ ${__("Approved · {0} salaries created", [s.additional_salaries])}</span>`;
		} else if (s.docstatus === 2) {
			status = `<span class="cp-status cp-status-off" title="${__("This period was cancelled. Its additional salaries were cancelled too.")}">${__("Cancelled")}</span>`;
		} else if (s.problems.length) {
			status = `<button type="button" class="cp-status cp-status-bad" data-action="problems" title="${__("Click to see what must be fixed before approving")}">
				${s.problems.length === 1 ? __("1 thing to fix before approving") : __("{0} things to fix before approving", [s.problems.length])}</button>`;
		} else {
			status = `<span class="cp-status cp-status-ok" title="${__("Nothing is blocking this period.")}">✓ ${__("Ready to approve")}</span>`;
		}
		this.$root.find(".cp-problems").html(status);
		this.personCard();
	}

	// ------------------------------------------------------------- events

	bind() {
		this.$root.on("change", ".cp-period", (e) => this.load($(e.currentTarget).val()));
		this.$root.on("change", ".cp-compare-select", (e) => this.change("set_compare", { choice: $(e.currentTarget).val() }));
		this.$root.on("click", "[data-action]", (e) => {
			const $el = $(e.currentTarget);
			const action = $el.attr("data-action");
			const $tr = $el.closest("tr[data-row]");
			const fn = this["on_" + action];
			if (fn) fn.call(this, $el, $tr);
		});
		this.$root.on("change", "tr[data-row] [data-field]", (e) => this.onCell($(e.currentTarget)));
		this.$root.on("input", ".cp-search-input", () => this.applySearch());
		this.$root.on("input", ".cp-pf-input", (e) => { this.pf.term = $(e.currentTarget).val(); this.applyPeopleFilter(); });
		this.$root.on("click", ".cp-pf-chip", (e) => { this.pf.kind = $(e.currentTarget).attr("data-pfkind"); this.$root.find(".cp-pf-chip").removeClass("cp-pf-on"); $(e.currentTarget).addClass("cp-pf-on"); this.applyPeopleFilter(); });
		this.$root.on("keydown", ".cp-search-input", (e) => {
			if (e.key === "Enter") this.applySearch(true);
			if (e.key === "Escape") this.on_clear();
		});
	}

	rowData($tr) {
		return (this.sheet[$tr.attr("data-table")] || []).find((r) => r.name === $tr.attr("data-row"));
	}

	onCell($input) {
		const $tr = $input.closest("tr[data-row]");
		const row = this.rowData($tr);
		if (!row) return;
		const field = $input.attr("data-field");
		this.applyCell($tr, row, field, $input);
	}

	applyCell($tr, row, field, $input) {
		const values = {};
		if (field === "locked") {
			row.locked = $input.is(":checked") ? 1 : 0;
			values.locked = row.locked;
		} else if (field === "adjustment") {
			row.adjustment = flt($input.val(), 2);
			row.fixed_final = 0;
			row.prior_system_amount = 0;
			values.adjustment = row.adjustment;
		} else if (field === "final_amount") {
			row.final_amount = flt($input.val(), 2);
			row.fixed_final = 1;
			row.prior_system_amount = 0;
			values.final_amount = row.final_amount;
			values.fixed_final = 1;
		} else {
			row[field] = $input.val();
			values[field] = row[field];
			const hay = [row.practitioner, row.employee, row.employee_name, row.source, row.remark].filter(Boolean).join(" ").toLowerCase();
			$tr.attr("data-search", hay);
		}
		// show the result straight away, then let the server confirm it
		if (row.fixed_final) row.adjustment = flt(row.final_amount - row.system_amount, 2);
		else row.final_amount = flt(flt(row.system_amount) + flt(row.adjustment), 2);
		const off = !!row.locked;
		$tr.find('[data-field="adjustment"]').val(flt(row.adjustment).toFixed(2)).prop("disabled", off);
		$tr.find('[data-field="final_amount"]').val(flt(row.final_amount).toFixed(2)).prop("disabled", off);
		$tr.find('[data-field="remark"], [data-field="source"]').prop("disabled", off);
		$tr.find(".cp-set").prop("hidden", !flt(row.prior_system_amount));
		$tr.find(".cp-prev").remove();
		$tr.find('[data-field="final_amount"]').parent().append(this.prevNote(row));
		$tr.toggleClass("cp-moved", this.moved(row));
		$tr.toggleClass("cp-adjusted", !!row.fixed_final || flt(row.adjustment) !== 0);

		const sheet = this.current;
		const args = { sheet, table: $tr.attr("data-table"), row: row.name, values };
		this.queue = this.queue
			.then(() => this.api("update_row", args))
			.then((fresh) => {
				if (this.current !== sheet) return;
				this.state.sheet = fresh;
				this.renderSummary();
				frappe.show_alert({ message: __("Saved"), indicator: "green" }, 2);
			})
			.catch(() => this.load());
	}

	on_employee($el, $tr) {
		const row = this.rowData($tr);
		if ($tr.attr("data-table") === "doctors") return this.splitDialog(row);
		frappe.prompt(
			[{ fieldname: "employee", fieldtype: "Link", options: "Employee", label: __("Employee to pay"), default: row.employee,
				get_query: () => ({ filters: { status: "Active" } }) }],
			(v) => this.change("update_row", { table: $tr.attr("data-table"), row: row.name, values: { employee: v.employee || "" } }),
			__("Pay to"), __("Set")
		);
	}

	// A doctor row is paid to one person, or divided between several by percentage
	// (a shared record such as "Dr A / Dr B").
	splitDialog(row) {
		const data = (row.shares || []).length
			? row.shares.map((sh) => ({ employee: sh.employee, employee_name: sh.employee_name, percent: flt(sh.percent) }))
			: [{ employee: row.employee || "", employee_name: row.employee_name || "", percent: 100 }];
		const rule = row.rule_shares || [];
		const ruleText = rule.map((sh) => `${this.esc(sh.employee_name)} <b>${flt(sh.percent)}%</b>`).join(" · ");
		const intro = rule.length
			? `<div class="cp-root cp-split-rule"><b>${__("Normal shares (sharing rule)")}:</b> ${ruleText}<br>
				<span>${__("A change here is for this period only. The next period goes back to the normal shares on its own. To change the normal shares, edit the sharing rule under Commission rules.")}</span></div>`
			: `<p class="text-muted small">${__("One line pays one person. Add lines to divide this doctor's {0} between several people; the shares must add up to 100%.", [this.money(row.final_amount)])}</p>`;
		const d = new frappe.ui.Dialog({
			title: __("Pay to: {0}", [row.practitioner || ""]),
			fields: [
				{ fieldtype: "HTML", fieldname: "intro", options: intro },
				{ fieldname: "shares", fieldtype: "Table", label: __("People paid this period"), in_place_edit: true, data, get_data: () => data,
					fields: [
						{ fieldname: "employee", fieldtype: "Link", options: "Employee", label: __("Employee"), in_list_view: 1, reqd: 1, columns: 4,
							get_query: () => ({ filters: { status: "Active" } }) },
						{ fieldname: "employee_name", fieldtype: "Data", label: __("Name"), in_list_view: 1, read_only: 1, fetch_from: "employee.employee_name", columns: 4 },
						{ fieldname: "percent", fieldtype: "Float", label: __("Share %"), in_list_view: 1, reqd: 1, columns: 2 },
					] },
				{ fieldtype: "HTML", fieldname: "tools", options: `<div class="cp-root cp-split-tools">
					<button type="button" class="cp-btn cp-btn-light cp-split-even">${__("Make the shares add up to 100%")}</button>
					<span>${__("After deleting someone who did not work this month, this shares their part among the others in proportion.")}</span></div>` },
			],
			primary_action_label: __("Set for this period"),
			primary_action: () => {
				const shares = (d.get_values() || {}).shares || [];
				const used = shares.filter((sh) => sh.employee);
				const total = used.reduce((a, sh) => a + flt(sh.percent), 0);
				if (used.length > 1 && Math.abs(total - 100) > 0.005) {
					frappe.msgprint(__("The shares add up to {0}%. They must add up to 100%.", [flt(total, 2)]));
					return;
				}
				d.hide();
				this.change("set_split", { row: row.name, shares: used.map((sh) => ({ employee: sh.employee, percent: used.length > 1 ? flt(sh.percent) : 100 })) });
			},
		});
		// scale whoever is left so the shares add up to 100, the rounding remainder to the first
		d.fields_dict.tools.$wrapper.on("click", ".cp-split-even", () => {
			const used = data.filter((sh) => sh.employee && flt(sh.percent) > 0);
			const total = used.reduce((a, sh) => a + flt(sh.percent), 0);
			if (!used.length || !total) return;
			used.forEach((sh) => { sh.percent = flt((flt(sh.percent) * 100) / total, 2); });
			used[0].percent = flt(used[0].percent + 100 - used.reduce((a, sh) => a + sh.percent, 0), 2);
			d.fields_dict.shares.grid.refresh();
		});
		if (rule.length && row.split_custom) {
			d.set_secondary_action_label(__("Back to the normal shares"));
			d.set_secondary_action(() => { d.hide(); this.change("set_split", { row: row.name, shares: [], reset: 1 }); });
		}
		d.show();
	}

	on_add($el) {
		const table = $el.attr("data-table");
		if (table === "others") {
			frappe.prompt(
				[{ fieldname: "employee", fieldtype: "Link", options: "Employee", label: __("Employee to pay"), reqd: 1,
					get_query: () => ({ filters: { status: "Active" } }) }],
				(v) => this.change("add_row", { table, employee: v.employee }), __("Add a commission row"), __("Add")
			);
		} else {
			frappe.prompt(
				[{ fieldname: "practitioner", fieldtype: "Link", options: "Healthcare Practitioner", label: __("Doctor"), reqd: 1 }],
				(v) => this.change("add_row", { table, practitioner: v.practitioner }), __("Add a doctor not in the report"), __("Add")
			);
		}
	}

	on_remove($el, $tr) {
		const row = this.rowData($tr);
		const table = $tr.attr("data-table");
		const manual = table === "doctors" ? !!row.not_in_report : !row.rule;
		const who = row.practitioner || row.employee_name || row.source || "";
		const message = manual
			? __("Remove {0} from this period? The row is deleted.", [who.bold()])
			: __("Remove {0} from this period? Nothing will be paid for this row. It stays in the list greyed out, and you can restore it.", [who.bold()]);
		frappe.confirm(message, () => this.change("remove_row", { table, row: row.name }));
	}

	on_restore($el, $tr) {
		this.change("restore_row", { table: $tr.attr("data-table"), row: $tr.attr("data-row") });
	}

	// --- comparison with last month -------------------------------------------------
	// A plain-language account of why this period's total differs from last month's,
	// built from the same figures as the table so the points always add up to the difference.
	explain(s, prev, prevTotal, missingList) {
		const m = (v) => this.money(Math.abs(v));
		const signed = (v) => `${v >= 0 ? "+" : "−"} ${m(v)}`;
		const name = (p) => this.esc((p.employee_name || p.employee || "").replace(/\s+/g, " ").trim());
		const diff = flt(s.grand_total - prevTotal, 2);
		const rows = s.people.filter((p) => p.employee).map((p) => {
			const before = flt(prev.people[p.employee]);
			return { p, before, change: flt(p.total - before, 2) };
		});
		const fresh = rows.filter((r) => !r.before && r.p.total > 0);
		const stayed = rows.filter((r) => r.before);
		const up = stayed.filter((r) => r.change > 0.005).sort((a, b) => b.change - a.change);
		const down = stayed.filter((r) => r.change < -0.005).sort((a, b) => a.change - b.change);
		const sum = (list, f) => list.reduce((t, r) => t + f(r), 0);
		const upTotal = sum(up, (r) => r.change), downTotal = sum(down, (r) => r.change);
		const freshTotal = sum(fresh, (r) => r.p.total), goneTotal = sum(missingList, (r) => flt(r.amount));
		const list = (items, f) => items.map(f).join("; ");
		const top = (items) => list(items.slice(0, 5), (r) => `${name(r.p)} <b>${signed(r.change)}</b> <span>(${m(r.before)} → ${m(r.p.total)})</span>`) +
			(items.length > 5 ? `; ${__("and {0} others", [items.length - 5])} <b>${signed(sum(items.slice(5), (r) => r.change))}</b>` : "");

		const n = (count, one, many) => (count === 1 ? one : many);
		const points = [];
		if (up.length) {
			const lead = up.slice(0, 3), share = upTotal ? Math.round((sum(lead, (r) => r.change) / upTotal) * 100) : 0;
			points.push(`<b>${__(n(up.length, "{0} person", "{0} people")+" earned more: {1}.", [up.length, signed(upTotal)])}</b> ${top(up)}.` +
				(up.length > 3 ? ` ${__("The first {0} make up {1}% of the rise.", [lead.length, share])}` : ""));
		}
		if (down.length) points.push(`<b>${__(n(down.length, "{0} person", "{0} people")+" earned less: {1}.", [down.length, signed(downTotal)])}</b> ${top(down)}.`);
		if (fresh.length) points.push(`<b>${__(n(fresh.length, "{0} person is paid this period but was not paid {2}: {1}.", "{0} people are paid this period but were not paid {2}: {1}."), [fresh.length, signed(freshTotal), this.then()])}</b> ${list(fresh, (r) => `${name(r.p)} ${m(r.p.total)}`)}.`);
		if (missingList.length) points.push(`<b>${__(n(missingList.length, "{0} person was paid {2} but is not on this period: {1}.", "{0} people were paid {2} but are not on this period: {1}."), [missingList.length, signed(-goneTotal), this.then()])}</b> ${list(missingList, (r) => `${name(r)} ${m(r.amount)}`)}. ${__("Use Add above if they should be paid.")}`);
		const changed = s.doctors.concat(s.others).filter((r) => !r.excluded && flt(r.adjustment) !== 0);
		const removed = s.doctors.concat(s.others).filter((r) => r.excluded && flt(r.system_amount));
		if (changed.length || removed.length) {
			points.push(`<b>${__("Changes made by HR on this period: {0}.", [signed(flt(s.total_adjustment))])}</b> ` +
				[changed.length ? __("{0} adjusted", [changed.length]) + ": " + list(changed, (r) => `${this.esc(r.practitioner || r.employee_name || r.source || "")} ${signed(flt(r.adjustment))}`) : "",
					removed.length ? __("{0} removed", [removed.length]) + ": " + list(removed, (r) => `${this.esc(r.practitioner || r.employee_name || r.source || "")} − ${m(r.system_amount)}`) : ""].filter(Boolean).join(". ") +
				`. ${__("These are already inside the figures above.")}`);
		}
		const check = flt(upTotal + downTotal + freshTotal - goneTotal, 2);
		const pct = prevTotal ? Math.abs((diff / prevTotal) * 100).toFixed(1) : "";
		const headline = Math.abs(diff) < 0.005
			? __("The total is the same as {0}.", [this.then(true)])
			: (diff > 0 ? __("This period is {0} higher than {2} ({1}%).", [m(diff), pct, this.then(true)]) : __("This period is {0} lower than {2} ({1}%).", [m(diff), pct, this.then(true)]));
		return `<div class="cp-explain">
			<h4>${prev.auto ? __("What changed since last month") : __("What changed since {0}", [this.then(true)])}</h4>
			<p class="cp-explain-head">${headline} <span>${m(prevTotal)} → ${m(s.grand_total)}</span></p>
			<ol>${points.map((p) => `<li>${p}</li>`).join("")}</ol>
			<p class="cp-explain-sum">${__("Adding up")}: ${[up.length ? signed(upTotal) : "", down.length ? signed(downTotal) : "", fresh.length ? signed(freshTotal) : "", missingList.length ? signed(-goneTotal) : ""].filter(Boolean).join("  ")}  =  <b>${signed(check)}</b>${Math.abs(check - diff) > 0.02 ? ` <span class="cp-pc-bad">${__("(does not match the difference of {0})", [signed(diff)])}</span>` : ""}</p>
			<p class="cp-explain-note">${prev.source === "payroll"
				? __("The earlier figure here is what payroll paid each person, which includes anything HR added by hand in Excel. This note shows who moved and by how much. It cannot say which item group caused a doctor's change, because that period's breakdown was never on this page; that becomes available once a period has been approved here.")
				: __("Compared with the last approved period on this page.")}</p>
		</div>`;
	}

	delta(now, before) {
		now = flt(now); before = flt(before);
		const diff = flt(now - before, 2);
		if (!before) return { diff, text: now ? __("new") : "", big: now >= 50 };
		const pct = (diff / before) * 100;
		return { diff, pct, text: `${diff > 0 ? "▲" : diff < 0 ? "▼" : ""} ${Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}%`, big: Math.abs(pct) >= 25 && Math.abs(diff) >= 50 };
	}

	prevOf(row) {
		const p = (this.sheet || {}).previous;
		return p && p.source && row.name in p.rows ? flt(p.rows[row.name]) : null;
	}

	moved(row) { const b = this.prevOf(row); return b !== null && !row.excluded && this.delta(row.final_amount, b).big; }

	// how the compared period is named in sentences: "last month", or its dates when HR chose another
	then(bare) {
		const p = this.sheet.previous;
		if (p.auto || !p.from_date) return __("last month");
		const dates = `${frappe.datetime.str_to_user(p.from_date)} – ${frappe.datetime.str_to_user(p.to_date)}`;
		return bare ? dates : __("in {0}", [dates]);
	}

	thenShort() {
		const p = this.sheet.previous;
		return p.auto || !p.from_date ? __("last month") : frappe.datetime.str_to_user(p.to_date).slice(3);
	}

	prevNote(row) {
		const before = this.prevOf(row);
		if (before === null || row.excluded) return "";
		const c = this.delta(row.final_amount, before);
		const cls = c.big ? "cp-prev cp-prev-big" : "cp-prev";
		const tip = this.sheet.previous.source === "sheet" ? __("Final amount for this row in the last approved period") : __("Commission payroll paid this person {0}", [this.then()]);
		return `<small class="${cls}" title="${tip}">${before ? __("{1} {0}", [this.money(before), this.thenShort()]) : __("not paid {0}", [this.thenShort()])}${before && c.text.trim() ? ` <b>${c.text}</b>` : ""}</small>`;
	}

	// Most rows are a percentage of sales. A row of another nature is marked and kept at the
	// bottom of its section, so it is not read as ordinary commission.
	kind(row) {
		if (!row.rule) return null; // hand-added rows already carry the "manual" tag
		if (/^shift consultations/i.test(row.source || "")) return [__("Shift fee"), __("Consultation fees for a shift, paid in full. Not a percentage of sales.")];
		if (/^fixed amount/i.test(row.source || "")) return [__("Fixed"), __("A fixed amount every period. Not based on sales.")];
		if (/^\d+ x /.test(row.calculation || "")) return [__("Per case"), __("An amount per case. Not a percentage of sales.")];
		return null;
	}

	on_rates($el, $tr) {
		this.api("get_rates", { sheet: this.current, row: $tr.attr("data-row") }).then((r) => {
			const pct = (v) => flt(v, 2) + "%";
			const has = r.period.length > 0;
			const span = has ? 5 : 1;
			const line = (label, value, cls) => `<tr class="${cls || ""}"><td colspan="${span}">${label}</td><td class="text-right">${value}</td></tr>`;
			const expense = r.deduction_percent ? `<div class="cp-build-warn">${__("This doctor has a {0} sales expense: it is taken off paid sales before the commission rate is applied, on every item group except Consultation, where commission is on the full amount.", [pct(r.deduction_percent)])}</div>` : "";
			let head = "", rows = "", intro;
			if (has) {
				intro = __("Source: {0}. Each item group is paid at its own rate; the rate on the page ({1}) is the average.", [`<b>${__("Doctors Net Commission report")}</b>`, pct(r.average)]);
				head = `<thead><tr><th>${__("Item group")}</th><th class="text-right">${__("Paid sales")}</th><th class="text-right">${__("Expense taken off")}</th>
					<th class="text-right">${__("Net sales")}</th><th class="text-right">${__("Rate")}</th><th class="text-right">${__("Commission")}</th></tr></thead>`;
				r.period.forEach((l, i) => {
					rows += `<tr><td><span class="cp-step">${i + 1}</span>${this.esc(l.item_group)}</td><td class="text-right">${this.money(l.gross_sales)}</td>
						<td class="text-right">${flt(l.expense_percent) ? pct(l.expense_percent) : `<span class="text-muted">${__("none")}</span>`}</td>
						<td class="text-right">${this.money(l.net_sales)}</td><td class="text-right"><b>${pct(l.commission_percent)}</b></td>
						<td class="text-right">${this.money(l.net_commission)}</td></tr>`;
				});
			} else if (r.configured.length) {
				intro = __("Rates set on the doctor's record. Refresh the figures to also see sales and commission per item group for this period.");
				head = `<thead><tr><th>${__("Item group")}</th><th class="text-right">${__("Rate")}</th></tr></thead>`;
				r.configured.forEach((l, i) => {
					rows += `<tr><td><span class="cp-step">${i + 1}</span>${this.esc(l.item_group)}</td><td class="text-right"><b>${pct(l.percent)}</b></td></tr>`;
				});
			} else {
				intro = __("No commission rates are set for this doctor.");
			}
			rows += line(`<b>${__("System amount")}</b>`, `<b>${this.money(r.system_amount)}</b>`, "cp-build-sys");
			if (r.removed) rows += line(__("Removed for this period"), this.money(-r.system_amount));
			else if (r.set_amount) rows += line(__("Final amount typed in by HR (difference {0})", [this.money(r.adjustment)]), this.money(r.final_amount));
			else if (flt(r.adjustment)) rows += line(__("Adjustment by HR"), this.money(r.adjustment));
			rows += line(`<b>${__("Final amount to pay")}</b>`, `<b>${this.money(r.final_amount)}</b>`, "cp-build-final");
			const d = new frappe.ui.Dialog({ title: __("How this is built: {0}", [r.practitioner || ""]), size: has ? "large" : "small", fields: [{ fieldtype: "HTML", fieldname: "rates" }] });
			d.fields_dict.rates.$wrapper.html(`<p>${intro}</p>
				<p class="text-muted small">${__("Period")} ${frappe.datetime.str_to_user(r.dates[0])} – ${frappe.datetime.str_to_user(r.dates[1])}</p>
				<table class="table table-bordered cp-rates cp-build">${head}<tbody>${rows}</tbody></table>${expense}
				${r.remark ? `<p class="text-muted small">${__("Remark")}: ${this.esc(r.remark)}</p>` : ""}`);
			d.show();
		});
	}

	on_build($el, $tr) {
		this.api("get_build", { sheet: this.current, row: $tr.attr("data-row") }).then((r) => {
			const line = (label, value, cls) => `<tr class="${cls || ""}"><td>${label}</td><td class="text-right">${value}</td></tr>`;
			let rows = "";
			let intro;
			if (r.manual) {
				intro = __("This row was added by hand. It does not come from a report or a rule, so its system amount is zero and the whole payment is the amount entered.");
			} else {
				intro = __("Rule: {0}", [`<b>${this.esc(r.rule_title)}</b>`]) +
					((r.valid_from || r.valid_to) ? ` <span class="text-muted">(${[r.valid_from ? __("from {0}", [frappe.datetime.str_to_user(r.valid_from)]) : "", r.valid_to ? __("until {0}", [frappe.datetime.str_to_user(r.valid_to)]) : ""].filter(Boolean).join(" ")})</span>` : "");
				r.steps.forEach((st, i) => {
					rows += line(`<span class="cp-step">${i + 1}</span>${this.esc(st.label)}`, st.money ? this.money(st.value) : flt(st.value));
				});
			}
			rows += line(`<b>${__("System amount")}</b>`, `<b>${this.money(r.system_amount)}</b>`, "cp-build-sys");
			if (r.removed) {
				rows += line(__("Removed for this period"), this.money(-r.system_amount));
			} else if (r.set_amount) {
				rows += line(__("Final amount typed in by HR (difference {0})", [this.money(r.adjustment)]), this.money(r.final_amount));
			} else if (flt(r.adjustment)) {
				rows += line(__("Adjustment by HR"), this.money(r.adjustment));
			}
			rows += line(`<b>${__("Final amount to pay")}</b>`, `<b>${this.money(r.final_amount)}</b>`, "cp-build-final");
			const notes = [
				r.rule_changed ? `<div class="cp-build-warn">${__("The rule has been changed since these figures were fetched. Refresh figures to recalculate.")}</div>` : "",
				r.rule_notes ? `<div class="cp-build-warn">${this.esc(r.rule_notes)}</div>` : "",
				r.remark ? `<p class="text-muted small">${__("Remark")}: ${this.esc(r.remark)}</p>` : "",
			].join("");
			const when = (v) => v ? frappe.datetime.str_to_user(v).slice(0, 16) : "";
			const tickets = (r.tickets || []).length ? `<p class="cp-build-head">${__("Tickets")}</p>
				<div class="cp-tickets"><table class="table table-bordered cp-rates"><thead><tr><th>${__("Patient")}</th><th>${__("Ticket taken")}</th>
				<th>${__("Seen by doctor")}</th><th class="text-right">${__("Paid")}</th><th>${__("Counted")}</th></tr></thead><tbody>${r.tickets.map((t) => `
				<tr class="${t.counted ? "" : "cp-skip"}"><td>${this.esc(t.patient_name)}</td><td>${when(t.issued)}</td><td>${when(t.seen)}</td>
				<td class="text-right">${this.money(t.paid_amount)}</td><td>${t.counted ? __("Yes") : `${__("No")}: ${this.esc(t.reason)}`}</td></tr>`).join("")}</tbody></table></div>` : "";
			const d = new frappe.ui.Dialog({
				size: (r.tickets || []).length ? "large" : "small",
				title: __("How this is built: {0}", [r.employee_name || ""]),
				fields: [{ fieldtype: "HTML", fieldname: "build" }],
			});
			d.fields_dict.build.$wrapper.html(`
				<p>${intro}</p>
				<p class="text-muted small">${__("Period")} ${frappe.datetime.str_to_user(r.period[0])} – ${frappe.datetime.str_to_user(r.period[1])}</p>
				<table class="table table-bordered cp-rates cp-build"><tbody>${rows}</tbody></table>${notes}${tickets}`);
			d.show();
		});
	}

	// While a search or card filter hides rows, the section total adds up only the rows
	// on screen, and says so; the whole-section figure stays beside it.
	shownTotals() {
		const t = this.sectionTotals;
		if (!t) return;
		["doctors", "others"].forEach((key) => {
			const $rows = this.$root.find(`tr[data-row][data-table="${key}"]`);
			const shown = $rows.filter((i, tr) => tr.style.display !== "none").map((i, tr) => tr.getAttribute("data-row")).get();
			const $label = this.$root.find(`[data-total-label="${key}"]`);
			let sys = t[`${key}-system`], adj = t[`${key}-adjustment`], fin = t[`${key}-final`];
			if (shown.length === $rows.length) {
				$label.text(__("Section total"));
			} else {
				const rows = this.sheet[key].filter((r) => shown.includes(r.name) && !r.excluded);
				// with a person chosen, a split row counts only that person's share
				const part = (r) => {
					const sh = this.person && (r.shares || []).find((x) => x.employee === this.person);
					return sh ? flt(sh.percent) / 100 : 1;
				};
				const own = (r) => {
					const sh = this.person && (r.shares || []).find((x) => x.employee === this.person);
					return sh ? flt(sh.amount) : flt(r.final_amount);
				};
				sys = rows.reduce((a, r) => a + flt(r.system_amount) * part(r), 0);
				fin = rows.reduce((a, r) => a + own(r), 0);
				adj = fin - sys;
				const shared = this.person && rows.some((r) => (r.shares || []).length);
				$label.html(`${shared ? __("This person's share of the rows shown") : shown.length === 1 ? __("Total of the 1 row shown") : __("Total of the {0} rows shown", [shown.length])} <span class="cp-total-note">${__("whole section {0}", [this.money(t[`${key}-final`])])}</span>`);
			}
			this.$root.find(`[data-total="${key}-system"]`).text(this.money(sys));
			this.$root.find(`[data-total="${key}-adjustment"]`).text(this.money(adj));
			this.$root.find(`[data-total="${key}-final"]`).text(this.money(fin));
		});
	}

	on_problems() {
		frappe.msgprint({ title: __("Before you approve"), indicator: "red",
			message: `<ul>${this.sheet.problems.map((p) => `<li>${this.esc(p)}</li>`).join("")}</ul>` });
	}

	on_search() { this.applySearch(true); }

	// a card filters the rows it stands for; clicking it again (or Grand Total) shows everyone
	on_kpi($el) {
		const kpi = $el.attr("data-kpi");
		this.kpi = kpi === "all" || this.kpi === kpi ? null : kpi;
		this.$root.find(".cp-card").removeClass("cp-card-on");
		if (this.kpi) this.$root.find(`.cp-card[data-kpi="${this.kpi}"]`).addClass("cp-card-on");
		this.$root.find(".cp-btn-moved").toggleClass("cp-btn-on", this.kpi === "moved");
		this.applySearch();
		const target = this.$root.find(this.kpi === "others" ? ".cp-section-others" : ".cp-search").get(0);
		if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
	}

	// a person in "Payable per person" filters both sections to the rows that pay them
	on_person($el) {
		// the card opens in place, right under the person: no jump, no filter
		const employee = $el.attr("data-employee");
		this.card = this.card === employee ? null : employee;
		this.$root.find(".cp-person").removeClass("cp-person-on");
		this.$root.find(".cp-card-row").remove();
		if (this.card) {
			$el.addClass("cp-person-on");
			$el.after(this.cardRow);
		}
		this.personCard();
	}

	on_closecard() {
		this.card = null;
		this.$root.find(".cp-person").removeClass("cp-person-on");
		this.$root.find(".cp-card-row").remove();
		this.personCard();
	}

	// from the card: show only this person's rows in sections 1 and 2
	on_personrows() {
		this.person = this.card;
		this.applySearch();
		this.$root.find(".cp-search").get(0).scrollIntoView({ behavior: "smooth", block: "start" });
	}

	// the Payable per person table: filter by name and by kind of person; the total line follows
	applyPeopleFilter() {
		const $panel = this.$root.find(".cp-people");
		if (!$panel.length) return;
		const words = (this.pf.term || "").toLowerCase().split(/\s+/).filter(Boolean);
		const kind = this.pf.kind;
		const active = !!words.length || kind !== "all";
		const hit = (el) => words.every((w) => (el.getAttribute("data-name") || "").includes(w));
		let n = 0, doctors = 0, others = 0, total = 0, before = 0;
		$panel.find("tr[data-pf]").each((i, tr) => {
			const d = tr.dataset;
			const ok = hit(tr) && (kind === "all" || (kind === "shared" ? d.shared === "1" : kind === "big" ? d.big === "1" : kind === "both" ? d.kind === "both" : d.kind === kind || d.kind === "both"));
			// "doctors only" / "other only" mean people who have nothing in the other section
			const exact = kind === "doctors" || kind === "others" ? d.kind === kind : true;
			const show = ok && exact;
			tr.style.display = show ? "" : "none";
			if (show) { n++; doctors += flt(d.doctors); others += flt(d.others); total += flt(d.total); before += flt(d.before); }
			const next = tr.nextElementSibling;
			if (next && next.hasAttribute("data-pfcard")) next.style.display = show ? "" : "none";
		});
		$panel.find("tr[data-pfmissing], tr.cp-missing-head").each((i, tr) => {
			const show = !active || (kind === "all" && (tr.classList.contains("cp-missing-head") ? !words.length : hit(tr)));
			tr.style.display = show ? "" : "none";
			// a person paid before but not now still counts in the "last month" total while their row shows
			if (show && active && tr.hasAttribute("data-pfmissing")) before += flt(tr.dataset.before);
		});
		const s = this.sheet, prev = s.previous, hasPrev = !!prev.source;
		const $f = $panel.find(".cp-pf-foot");
		const all = flt(s.grand_total);
		if (!active) {
			$f.find(".cp-pf-label").text(__("Grand total"));
			$f.find(".cp-col-doctors").html(this.money(s.doctors_final_total));
			$f.find(".cp-col-others").html(this.money(s.other_final_total));
			$f.find(".cp-col-pay").html(this.money(s.grand_total));
			if (hasPrev) {
				const pt = Object.values(prev.people).reduce((a, v) => a + flt(v), 0);
				$f.find(".cp-col-last").html(this.money(pt));
				$f.find(".cp-col-change").html(this.delta(s.grand_total, pt).text);
			}
		} else {
			$f.find(".cp-pf-label").html(`${n === 1 ? __("Total of the 1 person shown") : __("Total of the {0} people shown", [n])} <span class="cp-total-note">${__("whole table {0}", [this.money(all)])}</span>`);
			$f.find(".cp-col-doctors").html(this.money(doctors));
			$f.find(".cp-col-others").html(this.money(others));
			$f.find(".cp-col-pay").html(this.money(total));
			if (hasPrev) {
				$f.find(".cp-col-last").html(this.money(before));
				$f.find(".cp-col-change").html(this.delta(total, before).text);
			}
		}
		$panel.find(".cp-pf-count").text(active ? __("{0} of {1} people", [n, $panel.find("tr[data-pf]").length]) : "");
		$panel.find(".cp-pf-empty").remove();
		if (active && !n) $panel.find("tbody").prepend(`<tr class="cp-pf-empty"><td colspan="6" class="cp-none">${__("Nobody matches this filter.")}</td></tr>`);
	}

	// the chosen person's whole pay: basic salary, each commission line, and the total
	personCard() {
		const $card = this.$root.find(".cp-person-card");
		const employee = this.card;
		if (!employee) { this.cardHtml = null; $card.prop("hidden", true).empty(); return; }
		// the table is redrawn after every save: put the last card back at once, then refresh it
		if (this.cardHtml && this.cardFor === employee) $card.prop("hidden", false).html(this.cardHtml);
		this.api("get_person", { sheet: this.current, employee }).then((p) => {
			if (this.card !== employee) return;
			const $card = this.$root.find(".cp-person-card");
			const line = (label, amount, cls, note) => `<div class="cp-pc-line ${cls || ""}"><span>${label}${note ? `<small>${note}</small>` : ""}</span><b>${this.money(amount)}</b></div>`;
			const c = this.delta(p.commission, p.last_commission);
			$card.prop("hidden", false).html(`
				<div class="cp-pc-head">
					<div><h3>${this.esc(p.employee_name)}</h3>
						<p>${[p.employee, p.designation, p.department].filter(Boolean).map((x) => this.esc(x)).join(" · ")}${p.status !== "Active" ? ` · <span class="cp-pc-bad">${this.esc(p.status)}</span>` : ""}</p></div>
					<div class="cp-pc-tools"><button class="cp-btn cp-pc-rows" data-action="personrows" title="${__("Show only this person's rows in sections 1 and 2")}">${__("Show their rows")}</button>
						<button class="cp-pc-x" data-action="closecard" title="${__("Close")}" aria-label="${__("Close")}">×</button></div>
				</div>
				<div class="cp-pc-body">
					<div class="cp-pc-col">
						<h5>${__("This period")}</h5>
						${p.salary_structure ? line(__("Basic salary"), p.basic, "cp-pc-basic", this.esc(p.salary_structure)) : `<div class="cp-pc-line cp-pc-bad"><span>${__("No salary structure is assigned")}</span><b>–</b></div>`}
						${p.lines.map((l) => line(`<i class="cp-pc-sec cp-pc-sec${l.section}">${l.section}</i>${this.esc(l.label)}`, l.amount, "",
							[l.share ? __("{0}% share", [flt(l.share)]) : "", l.adjusted ? __("adjusted") : ""].filter(Boolean).join(" · "))).join("")}
						${line(__("Commission"), p.commission, "cp-pc-sub")}
						${line(__("Basic + commission"), p.total, "cp-pc-total")}
					</div>
					<div class="cp-pc-col">
						<h5>${__("For comparison")}</h5>
						${p.has_previous ? line(this.sheet.previous.auto ? __("Commission last month") : __("Commission {0}", [this.then(true)]), p.last_commission, "", c.text.trim() ? __("now {0}", [c.text.trim()]) : "") : ""}
						${p.last_slip ? line(__("Last salary slip, gross"), p.last_slip.gross_pay, "", `${frappe.datetime.str_to_user(p.last_slip.start_date)} – ${frappe.datetime.str_to_user(p.last_slip.end_date)}`) + line(__("Last salary slip, net"), p.last_slip.net_pay) : `<div class="cp-pc-line"><span>${__("No salary slip yet")}</span><b>–</b></div>`}
						<p class="cp-pc-note">${__("Basic + commission is not the salary slip: allowances, deductions and tax are added by payroll.")}</p>
					</div>
				</div>`);
			this.cardHtml = $card.html(); this.cardFor = employee;
		});
	}

	on_addmissing($el) {
		const employee = $el.attr("data-employee");
		this.kpi = null; this.person = null;
		this.term = employee; // show only the new row, ready for its amount
		this.change("add_missing", { employee }).then(() => {
			const $tr = this.$root.find(`tr[data-table="others"]`).filter((i, tr) => (tr.getAttribute("data-search") || "").includes(employee.toLowerCase())).last();
			if (!$tr.length) return;
			$tr.get(0).scrollIntoView({ behavior: "smooth", block: "center" });
			$tr.find('[data-field="final_amount"]').focus().select();
		});
	}

	payees(row) { return (row.shares || []).length ? row.shares.map((sh) => sh.employee) : [row.employee]; }

	on_clear() {
		this.$root.find(".cp-search-input").val("").focus();
		this.kpi = null;
		this.person = null;
		this.$root.find(".cp-card").removeClass("cp-card-on");
		this.applySearch();
	}

	// hides rows that do not match; totals and the cards always cover the whole period
	applySearch(jump) {
		const $input = this.$root.find(".cp-search-input");
		if (!$input.length) return;
		this.term = ($input.val() || "").trim();
		const words = this.term.toLowerCase().split(/\s+/).filter(Boolean);
		const kpi = this.kpi;
		const person = this.person && (this.sheet.people || []).some((p) => p.employee === this.person) ? this.person : (this.person = null);
		const paid = {};
		if (person) this.sheet.doctors.concat(this.sheet.others).forEach((r) => { paid[r.name] = this.payees(r).includes(person); });
		let shown = 0, total = 0;
		this.$root.find(".cp-section-doctors").toggle(kpi !== "others");
		this.$root.find(".cp-section-others").toggle(kpi !== "doctors");
		this.$root.find("tr[data-row]").each((i, tr) => {
			const hay = tr.getAttribute("data-search") || "";
			let match = words.every((w) => hay.includes(w));
			if (match && kpi === "adjusted") match = tr.classList.contains("cp-adjusted") || tr.classList.contains("cp-removed");
			if (match && kpi === "moved") match = tr.classList.contains("cp-moved");
			if (match && person) match = !!paid[tr.getAttribute("data-row")];
			if (kpi === "doctors" && tr.getAttribute("data-table") !== "doctors") match = false;
			if (kpi === "others" && tr.getAttribute("data-table") !== "others") match = false;
			tr.style.display = match ? "" : "none";
			total += 1;
			if (match) shown += 1;
		});
		const filtering = words.length || kpi === "adjusted" || kpi === "moved" || person;
		this.$root.find(".cp-nomatch").remove();
		["doctors", "others"].forEach((key) => {
			const $rows = this.$root.find(`tr[data-row][data-table="${key}"]`);
			if (filtering && $rows.length && !$rows.filter((i, tr) => tr.style.display !== "none").length) {
				this.$root.find(`.cp-section-${key} tbody`).append(`<tr class="cp-nomatch"><td colspan="9" class="cp-none">${
					words.length ? __("No match in this section.") : person ? __("This person has no rows in this section.") : kpi === "moved" ? __("No big changes in this section.") : __("No adjusted rows in this section.")}</td></tr>`);
			}
		});
		const label = { doctors: __("Doctors only"), others: __("Other commissions only"), adjusted: __("Adjusted rows only"), moved: __("Big changes only") }[kpi];
		const who = person ? ((this.sheet.people.find((p) => p.employee === person) || {}).employee_name || person) : "";
		this.$root.find(".cp-search-count").text(
			[who ? __("Only {0}", [who]) : "", label, words.length || kpi || person ? __("{0} of {1} rows", [shown, total]) : ""].filter(Boolean).join(" · "));
		this.$root.find(".cp-btn-clear").toggle(!!(words.length || kpi || person));
		const movedCount = this.$root.find("tr.cp-moved").length;
		this.$root.find(".cp-btn-moved").prop("hidden", !movedCount && kpi !== "moved")
			.text(__("Big changes ({0})", [movedCount])).toggleClass("cp-btn-on", kpi === "moved");
		this.shownTotals();
		if (jump && words.length) {
			const first = this.$root.find("tr[data-row]:visible").get(0);
			if (first) first.scrollIntoView({ behavior: "smooth", block: "center" });
		}
	}

	// a structural change: wait for pending cell saves, then redraw everything
	change(method, args, freeze) {
		const sheet = this.current;
		this.queue = this.queue
			.then(() => this.api(method, Object.assign({ sheet }, args), freeze))
			.then((fresh) => {
				if (fresh && fresh.name) { this.state.sheet = fresh; this.render(); } else return this.load();
			})
			.catch(() => this.load());
		return this.queue;
	}

	on_fetch() {
		const go = () => this.queue.then(() => this.api("fetch", { sheet: this.current })).then(() => this.load());
		if (this.sheet.fetch_status === "Fetched") {
			frappe.confirm(__("Fetch the figures again? Your adjustments and remarks are kept."), go);
		} else go();
	}

	on_copy() {
		frappe.confirm(__("Bring forward the adjustments and manual rows from the last approved period?"), () =>
			this.queue.then(() => this.api("copy_last", { sheet: this.current }, __("Copying"))).then((r) => {
				frappe.show_alert({ message: __("Copied {0} adjustment(s). Review them before approving.", [r.result.copied]), indicator: "green" });
				this.state.sheet = r.sheet;
				this.render();
			}));
	}

	on_approve() {
		const s = this.sheet;
		if (s.problems.length) {
			frappe.msgprint({ title: __("Cannot approve yet"), indicator: "orange", message: `<ul>${s.problems.map((p) => `<li>${this.esc(p)}</li>`).join("")}</ul>` });
			return;
		}
		const count = s.people.filter((p) => p.employee && p.total > 0).length;
		frappe.confirm(
			__("Approve {0} for {1} people? This creates the additional salaries for the payroll run.", [this.money(s.grand_total), count]),
			() => this.change("approve", {}, __("Creating additional salaries"))
		);
	}

	on_cancel() {
		frappe.confirm(__("Cancel this approval? Its additional salaries will be cancelled."), () =>
			this.change("cancel_approval", {}, __("Cancelling")));
	}

	on_reopen() {
		this.api("reopen", { sheet: this.current }, __("Reopening")).then((name) => this.load(name));
	}

	on_delete() {
		frappe.confirm(__("Delete this draft period and its adjustments?"), () =>
			this.queue.then(() => this.api("delete_draft", { sheet: this.current })).then(() => { this.current = null; this.load(); }));
	}

	on_salaries() {
		frappe.set_route("List", "Additional Salary", { ref_doctype: "Doctor Commission Sheet", ref_docname: this.current });
	}

	on_new() {
		const next = this.state.next_period;
		frappe.prompt(
			[
				{ fieldname: "from_date", fieldtype: "Date", label: __("From date"), reqd: 1, default: next.from_date },
				{ fieldname: "to_date", fieldtype: "Date", label: __("To date"), reqd: 1, default: next.to_date },
				{ fieldname: "posting_date", fieldtype: "Date", label: __("Payroll date"), reqd: 1, default: next.posting_date,
					description: __("Date put on each additional salary; must fall inside the payroll period") },
			],
			(v) => this.api("create_sheet", v, __("Starting period")).then((name) => this.load(name)),
			__("Start a commission period"), __("Start and fetch figures")
		);
	}

	poll() {
		const sheet = this.current;
		this.timer = setInterval(() => {
			if (frappe.get_route()[0] !== "commission-payroll" || this.current !== sheet) return clearInterval(this.timer);
			this.api("progress", { sheet }).then((status) => {
				if (status !== "Fetching") { clearInterval(this.timer); this.load(); }
			});
		}, 8000);
	}

	// -------------------------------------------------------------- rules

	// every recorded change to this period: who, when, which row, before and after
	on_history() {
		this.api("get_history", { sheet: this.current }).then((h) => {
			const d = new frappe.ui.Dialog({ title: __("Change history"), size: "extra-large", fields: [{ fieldtype: "HTML", fieldname: "list" }] });
			const day = (e) => frappe.datetime.str_to_user(e.creation.slice(0, 10));
			const body = h.entries.map((e, i) => {
				const change = e.old_value || e.new_value
					? (e.old_value && e.new_value ? `<span class="cp-h-old">${this.esc(e.old_value)}</span> → <b>${this.esc(e.new_value)}</b>` : this.esc(e.new_value || e.old_value))
					: "";
				const head = i === 0 || day(h.entries[i - 1]) !== day(e) ? `<tr class="cp-h-day"><td colspan="5">${day(e)}</td></tr>` : "";
				return `${head}<tr data-search="${this.esc([e.user, e.section, e.subject, e.action, e.old_value, e.new_value].join(" ").toLowerCase())}">
					<td class="cp-h-time">${e.creation.slice(11, 16)}</td><td>${this.esc(e.user)}</td>
					<td><span class="cp-h-sec">${this.esc(e.section || "")}</span> ${this.esc(e.subject || "")}</td>
					<td><b>${this.esc(e.action)}</b></td><td>${change}</td></tr>`;
			}).join("");
			d.fields_dict.list.$wrapper.html(`<div class="cp-root cp-history">
				<input type="text" class="cp-h-filter form-control" placeholder="${__("Filter by doctor, person or change…")}">
				<table class="cp-table cp-table-plain"><thead><tr><th>${__("Time")}</th><th>${__("Who")}</th><th>${__("Where")}</th><th>${__("What")}</th><th>${__("Before → after")}</th></tr></thead>
				<tbody>${body || `<tr><td colspan="5" class="cp-none">${__("No changes have been recorded for this period yet.")}</td></tr>`}</tbody></table>
				<p class="cp-h-note">${h.since ? __("The history began on {0}. Changes made before that were not recorded.", [frappe.datetime.str_to_user(String(h.since).slice(0, 10))]) : __("The history starts now. Changes made before today were not recorded.")}
					${__("Changes to the commission rules made since this period was started are included.")}</p></div>`);
			d.fields_dict.list.$wrapper.on("input", ".cp-h-filter", (ev) => {
				const words = $(ev.currentTarget).val().toLowerCase().split(/\s+/).filter(Boolean);
				d.fields_dict.list.$wrapper.find("tbody tr").each((i, tr) => {
					const text = tr.getAttribute("data-search");
					tr.style.display = text === null ? (words.length ? "none" : "") : words.every((w) => text.includes(w)) ? "" : "none";
				});
			});
			d.show();
		});
	}

	on_export() {
		window.open(`/api/method/rasiin_hr.rasiin_hr.page.commission_payroll.commission_payroll.export_excel?sheet=${encodeURIComponent(this.current)}`);
	}

	on_rules() {
		this.api("get_rules").then((rules) => {
			const manager = this.state.is_manager;
			const names = {};
			this.sheet.doctors.forEach((row) => (row.rule_shares || []).concat(row.shares || []).forEach((sh) => { names[sh.employee] = sh.employee_name; }));
			const describe = (r) => {
				if (r.source_type === "Shared Doctor") {
					let list = [];
					try { list = JSON.parse(r.shares || "[]"); } catch (e) { list = []; }
					return `${__("Shares of {0}", [this.esc(r.practitioner)])}: ${list.map((sh) => `${this.esc((names[sh.employee] || sh.employee))} ${flt(sh.percent)}%`).join(" · ")}`;
				}
				if (r.source_type === "Fixed Amount") return __("Fixed {0}", [this.money(r.fixed_amount)]);
				const src = r.source_type === "Item Group Sales" ? __("{0} sales", [r.item_group])
					: r.source_type === "Shift Consultation Fees" ? __("{0} consultations {1}-{2}", [r.practitioner, (r.from_time || "").slice(0, 5), (r.to_time || "").slice(0, 5)]) : r.report;
				if (r.source_type === "Report" && r.aggregate === "Number of Rows") return `${this.esc(src)}: ${this.money(r.amount_per_row)} ${__("per row")}`;
				return `${this.esc(src)}${flt(r.deduction_percent) ? " − " + flt(r.deduction_percent) + "%" : ""} × ${flt(r.rate_percent)}%`;
			};
			const dates = (r) => [r.valid_from ? __("from {0}", [frappe.datetime.str_to_user(r.valid_from)]) : "", r.valid_to ? __("until {0}", [frappe.datetime.str_to_user(r.valid_to)]) : ""].filter(Boolean).join(" ");
			const body = rules
				.map((r) => `<tr class="${r.enabled ? "" : "cp-off"}"><td><b>${this.esc(r.title)}</b><br><small>${dates(r)}</small></td>
					<td>${r.source_type === "Shared Doctor" ? `<span class="text-muted">${__("several people")}</span>` : this.esc(r.employee_name)}</td><td>${describe(r)}</td>
					<td>${r.enabled ? __("On") : __("Off")}</td>
					<td>${manager ? `<button class="btn btn-xs btn-default" data-rule="${this.esc(r.name)}">${__("Edit")}</button>` : ""}</td></tr>`)
				.join("");
			const d = new frappe.ui.Dialog({ title: __("Commission rules"), size: "large", fields: [{ fieldtype: "HTML", fieldname: "list" }] });
			d.fields_dict.list.$wrapper.html(`
				<p class="text-muted">${__("Each rule fills one row of section 2, except a Shared Doctor rule, which sets the normal shares of a shared record in section 1. To change a rate or the shares from a date, set 'Valid to' on the old rule and add a new one.")}</p>
				<table class="table table-bordered cp-rules"><thead><tr><th>${__("Rule")}</th><th>${__("Pay to")}</th><th>${__("Calculation")}</th><th></th><th></th></tr></thead>
				<tbody>${body || `<tr><td colspan="5">${__("No rules yet.")}</td></tr>`}</tbody></table>`);
			if (manager) d.set_primary_action(__("New rule"), () => { d.hide(); this.editRule(); });
			d.fields_dict.list.$wrapper.on("click", "[data-rule]", (e) => {
				d.hide();
				this.editRule(rules.find((r) => r.name === $(e.currentTarget).attr("data-rule")));
			});
			d.show();
		});
	}

	editRule(rule) {
		const isReport = "eval:doc.source_type=='Report'";
		const isShift = "eval:doc.source_type=='Shift Consultation Fees'";
		const isShared = "eval:doc.source_type=='Shared Doctor'";
		const needsDoctor = "eval:in_list(['Shift Consultation Fees','Shared Doctor'], doc.source_type)";
		let shareData = [];
		const names = {};
		this.sheet.doctors.forEach((row) => (row.rule_shares || []).concat(row.shares || []).forEach((sh) => { names[sh.employee] = sh.employee_name; }));
		try { shareData = JSON.parse((rule && rule.shares) || "[]").map((sh) => ({ employee: sh.employee, employee_name: names[sh.employee] || "", percent: flt(sh.percent) })); } catch (e) { shareData = []; }
		const d = new frappe.ui.Dialog({
			title: rule ? __("Edit rule") : __("New rule"),
			size: "large",
			fields: [
				{ fieldname: "title", fieldtype: "Data", label: __("Title"), reqd: 1 },
				{ fieldname: "employee", fieldtype: "Link", options: "Employee", label: __("Pay to (employee)"), depends_on: "eval:doc.source_type!='Shared Doctor'", mandatory_depends_on: "eval:doc.source_type!='Shared Doctor'" },
				{ fieldname: "enabled", fieldtype: "Check", label: __("Enabled"), default: 1 },
				{ fieldtype: "Column Break" },
				{ fieldname: "valid_from", fieldtype: "Date", label: __("Valid from") },
				{ fieldname: "valid_to", fieldtype: "Date", label: __("Valid to"), description: __("Compared with the period's end date") },
				{ fieldtype: "Section Break", label: __("Where the figure comes from") },
				{ fieldname: "source_type", fieldtype: "Select", label: __("Source"), options: "Report\nItem Group Sales\nShift Consultation Fees\nFixed Amount\nShared Doctor", reqd: 1, default: "Report" },
				{ fieldname: "practitioner", fieldtype: "Link", options: "Healthcare Practitioner", label: __("Doctor"), depends_on: needsDoctor, mandatory_depends_on: needsDoctor,
					description: __("For a Shared Doctor rule: the shared record as it appears in section 1") },
				{ fieldname: "share_table", fieldtype: "Table", label: __("Normal shares (must add up to 100%)"), depends_on: isShared, in_place_edit: true, data: shareData, get_data: () => shareData,
					fields: [
						{ fieldname: "employee", fieldtype: "Link", options: "Employee", label: __("Employee"), in_list_view: 1, reqd: 1, columns: 4, get_query: () => ({ filters: { status: "Active" } }) },
						{ fieldname: "employee_name", fieldtype: "Data", label: __("Name"), in_list_view: 1, read_only: 1, fetch_from: "employee.employee_name", columns: 4 },
						{ fieldname: "percent", fieldtype: "Float", label: __("Share %"), in_list_view: 1, reqd: 1, columns: 2 },
					] },
				{ fieldname: "from_time", fieldtype: "Time", label: __("Shift from"), depends_on: isShift, mandatory_depends_on: isShift },
				{ fieldname: "to_time", fieldtype: "Time", label: __("Shift to"), depends_on: isShift, mandatory_depends_on: isShift },
				{ fieldname: "time_basis", fieldtype: "Select", label: __("Count a ticket when"), options: "Ticket issued in the shift and seen that day\nDoctor saw the patient in the shift", default: "Ticket issued in the shift and seen that day", depends_on: isShift },
				{ fieldname: "report", fieldtype: "Link", options: "Report", label: __("Report"), depends_on: isReport, mandatory_depends_on: isReport },
				{ fieldname: "item_group", fieldtype: "Link", options: "Item Group", label: __("Item group"), depends_on: "eval:doc.source_type=='Item Group Sales'", mandatory_depends_on: "eval:doc.source_type=='Item Group Sales'" },
				{ fieldtype: "Column Break" },
				{ fieldname: "aggregate", fieldtype: "Select", label: __("Measure"), options: "Sum of Column\nNumber of Rows", default: "Sum of Column", depends_on: isReport },
				{ fieldname: "value_column", fieldtype: "Data", label: __("Amount column"), description: __("Column heading in the report to add up, e.g. Net Amount"), depends_on: "eval:doc.source_type=='Report' && doc.aggregate=='Sum of Column'" },
				{ fieldname: "filter_column", fieldtype: "Data", label: __("Only rows where column (optional)"), depends_on: isReport },
				{ fieldname: "filter_value", fieldtype: "Data", label: __("Contains any of (separate words with commas)"), depends_on: isReport },
				{ fieldtype: "Section Break", label: __("How the commission is worked out") },
				{ fieldname: "deduction_percent", fieldtype: "Percent", label: __("Deduct % first"), description: __("25 means commission is calculated on 75% of the figure"), depends_on: "eval:!in_list(['Fixed Amount','Shared Doctor'], doc.source_type)" },
				{ fieldname: "rate_percent", fieldtype: "Percent", label: __("Commission %"), depends_on: "eval:!in_list(['Fixed Amount','Shared Doctor'], doc.source_type) && doc.aggregate!='Number of Rows'" },
				{ fieldtype: "Column Break" },
				{ fieldname: "amount_per_row", fieldtype: "Currency", label: __("Amount per row"), depends_on: "eval:doc.source_type=='Report' && doc.aggregate=='Number of Rows'" },
				{ fieldname: "fixed_amount", fieldtype: "Currency", label: __("Fixed amount"), depends_on: "eval:doc.source_type=='Fixed Amount'" },
				{ fieldtype: "Section Break" },
				{ fieldname: "notes", fieldtype: "Small Text", label: __("Notes") },
			],
			primary_action_label: __("Save rule"),
			primary_action: (values) => {
				values.enabled = values.enabled ? 1 : 0;
				if (values.source_type === "Shared Doctor") {
					values.shares = JSON.stringify(shareData.filter((sh) => sh.employee).map((sh) => ({ employee: sh.employee, percent: flt(sh.percent) })));
					values.employee = (shareData.find((sh) => sh.employee) || {}).employee;
				}
				delete values.share_table;
				this.api("save_rule", { values, name: rule ? rule.name : null }).then(() => {
					d.hide();
					frappe.show_alert({ message: __("Rule saved. Refresh figures to apply it to this period."), indicator: "green" });
					this.on_rules();
				});
			},
		});
		if (rule) {
			const values = Object.assign({}, rule);
			delete values.shares;
			["from_time", "to_time"].forEach((f) => { if (values[f]) values[f] = String(values[f]).slice(0, 8); else delete values[f]; });
			d.set_values(values);
		}
		d.show();
	}
}
