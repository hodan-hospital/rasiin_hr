// Doctor Commission Sheet: one page for a payroll period's doctor commission.
// Section 1 copies Doctors Net Commission, section 2 holds rule-based and manual
// commissions. Both are adjustable; system amounts are never edited.

const DCS_TABLES = ["doctor_commissions", "other_commissions"];

frappe.ui.form.on("Doctor Commission Sheet", {
	onload(frm) {
		if (frm.is_new() && !frm.doc.from_date) {
			// payroll period runs 26th to 25th
			const today = frappe.datetime.str_to_obj(frappe.datetime.get_today());
			let end = new Date(today.getFullYear(), today.getMonth(), 25);
			if (today.getDate() < 20) end = new Date(today.getFullYear(), today.getMonth() - 1, 25);
			const start = new Date(end.getFullYear(), end.getMonth() - 1, 26);
			frm.set_value("from_date", frappe.datetime.obj_to_str(start));
			frm.set_value("to_date", frappe.datetime.obj_to_str(end));
			frm.set_value("posting_date", frappe.datetime.obj_to_str(end));
		}
		if (frm.is_new() && !frm.doc.company) {
			frm.set_value("company", frappe.defaults.get_default("company"));
		}
	},

	setup(frm) {
		frm.set_query("salary_component", () => ({ filters: { type: "Earning", disabled: 0 } }));
		frm.set_query("employee", "doctor_commissions", () => ({ filters: { status: "Active" } }));
		frm.set_query("employee", "other_commissions", () => ({ filters: { status: "Active" } }));

		frappe.realtime.on("doctor_commission_sheet_fetched", (data) => {
			if (cur_frm && cur_frm.doctype === "Doctor Commission Sheet" && data.sheet === cur_frm.doc.name) {
				cur_frm.reload_doc();
			}
		});
	},

	refresh(frm) {
		const fetching = frm.doc.fetch_status === "Fetching";
		frm.dashboard.clear_headline();

		if (frm.doc.docstatus === 0 && !frm.is_new()) {
			if (fetching) {
				frm.dashboard.set_headline(
					__("Fetching figures from the reports. This takes a couple of minutes; the page updates by itself.")
				);
				dcs_poll(frm);
			} else {
				frm.add_custom_button(
					frm.doc.fetch_status === "Fetched" ? __("Refresh Figures") : __("Fetch Figures"),
					() => dcs_fetch(frm)
				).addClass(frm.doc.fetch_status === "Fetched" ? "" : "btn-primary");
				frm.add_custom_button(__("Copy Adjustments From Last Sheet"), () => dcs_copy(frm));
			}
			if (frm.doc.fetch_status === "Failed") {
				frm.dashboard.set_headline(__("The last fetch failed. Try again; if it keeps failing see the Fetch Error field."));
			}
		}

		if (frm.doc.docstatus === 1) {
			frm.add_custom_button(__("Additional Salaries"), () => {
				frappe.set_route("List", "Additional Salary", {
					ref_doctype: "Doctor Commission Sheet",
					ref_docname: frm.doc.name,
				});
			}, __("View"));
		}
		frm.add_custom_button(__("Commission Rules"), () => frappe.set_route("List", "Doctor Commission Rule"), __("View"));

		DCS_TABLES.forEach((table) => {
			frm.fields_dict[table].grid.wrapper.toggleClass("dcs-busy", fetching);
		});
		frm.toggle_enable(DCS_TABLES, !fetching);
		dcs_render_summary(frm);
	},

	from_date: (frm) => dcs_dates_changed(frm),
	to_date(frm) {
		if (frm.doc.to_date && frm.is_new()) frm.set_value("posting_date", frm.doc.to_date);
		dcs_dates_changed(frm);
	},
});

const dcs_row_events = {
	adjustment(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		if (row.fixed_final) {
			// typing an adjustment switches the row back to system + adjustment
			row.fixed_final = 0;
		}
		dcs_recalculate(frm);
	},
	final_amount(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		if (!row.fixed_final) row.fixed_final = 1;
		dcs_recalculate(frm);
	},
	fixed_final(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		if (!row.fixed_final) row.adjustment = 0;
		dcs_recalculate(frm);
	},
	employee: (frm) => dcs_render_summary(frm),
};

frappe.ui.form.on("Doctor Commission Sheet Doctor", Object.assign({
	doctor_commissions_remove: (frm) => dcs_recalculate(frm),
	practitioner(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		if (!row.practitioner || row.employee) return;
		frappe.db.get_value("Healthcare Practitioner", row.practitioner, "employee_commisison").then((r) => {
			if (r.message && r.message.employee_commisison) {
				frappe.model.set_value(cdt, cdn, "employee", r.message.employee_commisison);
			}
		});
	},
}, dcs_row_events));

frappe.ui.form.on("Doctor Commission Sheet Other", Object.assign({
	other_commissions_remove: (frm) => dcs_recalculate(frm),
	other_commissions_add(frm, cdt, cdn) {
		const row = locals[cdt][cdn];
		if (!row.source) row.source = __("Manual");
		frm.refresh_field("other_commissions");
	},
}, dcs_row_events));

function dcs_recalculate(frm) {
	let grand = { system: 0, adjustment: 0, final: 0 };
	[["doctors", "doctor_commissions"], ["other", "other_commissions"]].forEach(([prefix, table]) => {
		let system = 0, adjustment = 0, final = 0;
		(frm.doc[table] || []).forEach((row) => {
			row.system_amount = flt(row.system_amount, 2);
			if (row.fixed_final) {
				row.final_amount = flt(row.final_amount, 2);
				row.adjustment = flt(row.final_amount - row.system_amount, 2);
			} else {
				row.adjustment = flt(row.adjustment, 2);
				row.final_amount = flt(row.system_amount + row.adjustment, 2);
			}
			system += row.system_amount;
			adjustment += row.adjustment;
			final += row.final_amount;
		});
		frm.doc[prefix + "_system_total"] = flt(system, 2);
		frm.doc[prefix + "_adjustment_total"] = flt(adjustment, 2);
		frm.doc[prefix + "_final_total"] = flt(final, 2);
		grand.system += flt(system, 2);
		grand.adjustment += flt(adjustment, 2);
		grand.final += flt(final, 2);
		frm.refresh_field(table);
	});
	frm.doc.total_system_amount = flt(grand.system, 2);
	frm.doc.total_adjustment = flt(grand.adjustment, 2);
	frm.doc.grand_total = flt(grand.final, 2);
	frm.refresh_fields([
		"doctors_system_total", "doctors_adjustment_total", "doctors_final_total",
		"other_system_total", "other_adjustment_total", "other_final_total",
		"total_system_amount", "total_adjustment", "grand_total",
	]);
	frm.dirty();
	dcs_render_summary(frm);
}

function dcs_dates_changed(frm) {
	if (!frm.is_new() && frm.doc.fetch_status === "Fetched") {
		frappe.show_alert({ message: __("Period changed. Save, then Refresh Figures."), indicator: "orange" });
	}
}

function dcs_fetch(frm) {
	const run = () =>
		frm.call("fetch_figures").then(() => {
			frappe.show_alert({ message: __("Fetching figures in the background"), indicator: "blue" });
			frm.reload_doc();
		});
	if (frm.is_dirty()) {
		frm.save().then(run);
	} else {
		run();
	}
}

function dcs_copy(frm) {
	const run = () =>
		frm.call("copy_adjustments_from_last_sheet").then((r) => {
			if (!r.message) return;
			frappe.msgprint(__("Copied {0} adjustment(s) from {1}. Review them before approving.", [r.message.copied, r.message.sheet]));
			frm.reload_doc();
		});
	frappe.confirm(__("Bring forward the adjustments and manual rows from the last approved sheet?"), () => {
		if (frm.is_dirty()) frm.save().then(run);
		else run();
	});
}

function dcs_poll(frm) {
	// fallback when the realtime message is missed
	if (frm.__dcs_timer) return;
	frm.__dcs_timer = setInterval(() => {
		if (!cur_frm || cur_frm.doc.name !== frm.doc.name || cur_frm.doctype !== "Doctor Commission Sheet") {
			clearInterval(frm.__dcs_timer);
			frm.__dcs_timer = null;
			return;
		}
		frm.call("fetch_progress").then((r) => {
			if (r.message && r.message !== "Fetching") {
				clearInterval(frm.__dcs_timer);
				frm.__dcs_timer = null;
				frm.reload_doc();
			}
		});
	}, 10000);
}

function dcs_render_summary(frm) {
	const field = frm.fields_dict.summary_html;
	if (!field) return;
	const people = {};
	const add = (row, key) => {
		const id = row.employee || "";
		if (!people[id]) people[id] = { employee: id, name: row.employee_name || "", doctors: 0, other: 0, missing: [] };
		people[id][key] += flt(row.final_amount);
		if (!id && flt(row.final_amount)) people[id].missing.push(row.practitioner || row.source || "?");
	};
	(frm.doc.doctor_commissions || []).forEach((row) => add(row, "doctors"));
	(frm.doc.other_commissions || []).forEach((row) => add(row, "other"));

	const currency = frappe.defaults.get_default("currency");
	const money = (v) => format_currency(v, currency, 2);
	const rows = Object.values(people)
		.filter((p) => p.doctors || p.other)
		.sort((a, b) => (b.doctors + b.other) - (a.doctors + a.other));
	if (!rows.length) {
		field.$wrapper.html(`<div class="text-muted">${__("Nothing to pay yet.")}</div>`);
		return;
	}
	let total = 0;
	const body = rows.map((p) => {
		const sum = flt(p.doctors + p.other, 2);
		total += sum;
		const who = p.employee
			? `${frappe.utils.escape_html(p.name || "")} <span class="text-muted">${frappe.utils.escape_html(p.employee)}</span>`
			: `<span class="text-danger">${__("No employee chosen")}: ${frappe.utils.escape_html(p.missing.join(", "))}</span>`;
		const cls = sum < 0 ? "text-danger" : "";
		return `<tr><td>${who}</td><td class="text-right">${money(p.doctors)}</td>
			<td class="text-right">${money(p.other)}</td><td class="text-right ${cls}"><b>${money(sum)}</b></td></tr>`;
	}).join("");
	field.$wrapper.html(`
		<table class="table table-bordered table-condensed" style="max-width:820px">
			<thead><tr><th>${__("Person")}</th><th class="text-right">${__("Doctors Net Commission")}</th>
			<th class="text-right">${__("Other Commissions")}</th><th class="text-right">${__("Payable")}</th></tr></thead>
			<tbody>${body}</tbody>
			<tfoot><tr><th>${rows.length} ${__("people")}</th><th></th><th></th><th class="text-right">${money(total)}</th></tr></tfoot>
		</table>`);
}
