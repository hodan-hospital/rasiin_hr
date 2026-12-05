// Hodan Hospital HR analytics UI for the hrm-dashboard page. Styles: hrm_dashboard.css
frappe.provide("rasiin_hr");

rasiin_hr.HRAnalyticsDashboard = class HRAnalyticsDashboard {
	constructor(wrapper, opts = {}) {
		if (opts.main) {
			// Embedded inside another page (e.g. the standard dashboard-view).
			const host_page = opts.page;
			this.page = {
				main: opts.main,
				set_indicator: (...args) => host_page && host_page.set_indicator(...args),
				clear_indicator: () => host_page && host_page.clear_indicator(),
			};
		} else {
			this.page = frappe.ui.make_app_page({
				parent: wrapper,
				title: __("Employee Hiring & Turnover Analysis"),
				single_column: true,
			});
			this.page.container.addClass("full-width");
		}
		this.page.main.addClass("hr-analytics-page");
		this.year = new Date().getFullYear();
		this.data_mode = "live";
		this.view = "hiring";
		this.company = frappe.defaults.get_user_default("Company") || "";
		this.render_shell();
		this.bind_actions();
		if (opts.view && opts.view !== this.view) {
			this.set_view(opts.view);
		} else {
			this.load_data();
		}
	}

	render_shell() {
		const years = Array.from({ length: 7 }, (_, index) => this.year - 5 + index);
		const year_options = years
			.map(
				(year) =>
					`<option value="${year}" ${year === this.year ? "selected" : ""}>${__("January - December")} ${year}</option>`
			)
			.join("");
		const user_name = frappe.utils.escape_html(
			frappe.session.user_fullname || __("HR Manager")
		);

		this.page.main.html(`
			<div class="hr-analytics">
				<aside class="hr-sidebar">
					<div class="hr-brand">
						<div class="hr-brand-logo">
							<span class="hr-brand-name">Hodan Hospital</span>
						</div>
					</div>
					<nav class="hr-nav" aria-label="${__("HR navigation")}">
						${this.nav_item("Dashboard", "fa-home", "view|hiring", true)}
						${this.nav_item("Departures & Onboarded Staff", "fa-exchange", "view|movement")}
					</nav>
					<div class="hr-sidebar-note">
						<span>${__("Better Care")}</span>
						<span>${__("Healthier Community")}</span>
						<div class="hr-note-line"></div>
					</div>
				</aside>

				<main class="hr-dashboard-main">
					<header class="hr-topbar">
						<div class="hr-heading">
							<div class="hr-heading-brand">
								<div class="hr-subtitle">${__("HR Analytics Dashboard")}</div>
							</div>
							<div class="hr-title-divider"></div>
							<div class="hr-report-title">
								<strong class="js-view-title">${__("Employee Hiring & Turnover Analysis")}</strong>
								<span class="js-view-subtitle">${__("Monitor your workforce changes and salary impact")}</span>
							</div>
						</div>
						<div class="hr-topbar-tools">
							<label class="hr-year-picker">
								<i class="fa fa-calendar"></i>
								<select class="js-dashboard-year" aria-label="${__("Select year")}">
									${year_options}
								</select>
							</label>
							<label class="hr-data-mode-picker hr-company-picker js-company-picker" style="display:none">
								<i class="fa fa-building"></i>
								<select class="js-dashboard-company" aria-label="${__("Select company")}"></select>
							</label>
							<button class="hr-refresh-btn js-pnl-refresh" type="button" style="display:none" title="${__("Recalculate from the ledger")}">
								<i class="fa fa-refresh"></i>
							</button>
							<label class="hr-data-mode-picker js-data-mode-picker">
								<i class="fa fa-database"></i>
								<select class="js-dashboard-data-mode" aria-label="${__("Select data mode")}">
									<option value="sample">${__("Sample data")}</option>
									<option value="live" selected>${__("Live HR data")}</option>
								</select>
							</label>
							<div class="hr-manager">
								<span class="hr-avatar"><i class="fa fa-user"></i></span>
								<span>${user_name}</span>
								<i class="fa fa-angle-down"></i>
							</div>
						</div>
					</header>
					<div class="hr-dashboard-content js-dashboard-content">
						<div class="hr-loading"><span class="hr-spinner"></span>${__("Loading workforce analytics...")}</div>
					</div>
				</main>
			</div>
		`);
	}

	nav_item(label, icon, route, active = false) {
		return `
			<button class="hr-nav-item ${active ? "is-active" : ""}" type="button" data-route="${route}">
				<i class="fa ${icon}"></i><span>${__(label)}</span>
			</button>`;
	}

	bind_actions() {
		this.page.main.on("change", ".js-dashboard-year", (event) => {
			this.year = Number(event.currentTarget.value);
			this.load_data();
		});

		this.page.main.on("change", ".js-dashboard-data-mode", (event) => {
			this.data_mode = event.currentTarget.value;
			this.load_data();
		});

		this.page.main.on("change", ".js-dashboard-company", (event) => {
			this.company = event.currentTarget.value;
			this.load_data();
		});

		this.page.main.on("click", ".js-pnl-refresh", () => this.load_data(true));

		this.page.main.on("change", ".js-mv-from, .js-mv-to", () => {
			this.mv_from = this.page.main.find(".js-mv-from").val();
			this.mv_to = this.page.main.find(".js-mv-to").val();
			this.load_movement();
		});
		this.page.main.on("click", ".js-mv-preset", (event) => {
			const preset = event.currentTarget.dataset.preset;
			const year = new Date().getFullYear();
			if (preset === "all") {
				this.mv_from = "2000-01-01";
				this.mv_to = `${year}-12-31`;
			} else {
				const y = preset === "last" ? year - 1 : year;
				this.mv_from = `${y}-01-01`;
				this.mv_to = `${y}-12-31`;
			}
			this.load_movement();
		});
		this.page.main.on("click", ".js-mv-tab", (event) => {
			this.mv_tab = event.currentTarget.dataset.tab;
			this.render_movement_table();
		});
		this.page.main.on("input", ".js-mv-search", (event) => {
			this.mv_search = event.currentTarget.value;
			this.render_movement_table();
		});
		this.page.main.on("click", ".js-mv-export", () => this.export_movement());

		this.page.main.on("click", ".hr-nav-item", (event) => {
			const route = event.currentTarget.dataset.route;
			if (!route) return;
			if (route.startsWith("view|")) {
				this.set_view(route.split("|")[1]);
				return;
			}
			frappe.set_route(...route.split("|"));
		});
	}

	set_view(view) {
		if (this.view === view) return;
		this.view = view;
		const is_pnl = view === "pnl";
		const is_movement = view === "movement";
		const titles = {
			hiring: [__("Employee Hiring & Turnover Analysis"), __("Monitor your workforce changes and salary impact")],
			movement: [__("Departures & Onboarded Staff"), __("Who left, who joined, and the salary each was paid")],
			pnl: [__("Hospital Profit & Loss"), __("Is the hospital making a profit or a loss?")],
		};
		this.page.main.find(".hr-nav-item").removeClass("is-active");
		this.page.main.find(`.hr-nav-item[data-route="view|${view}"]`).addClass("is-active");
		this.page.main.find(".js-view-title").text(titles[view][0]);
		this.page.main.find(".js-view-subtitle").text(titles[view][1]);
		this.page.main.find(".js-company-picker, .js-pnl-refresh").toggle(is_pnl);
		this.page.main.find(".js-data-mode-picker").toggle(view === "hiring");
		this.page.main.find(".hr-year-picker").toggle(!is_movement);
		this.load_data();
	}

	async load_data(refresh = false) {
		if (this.view === "pnl") {
			return this.load_pnl(refresh);
		}
		if (this.view === "movement") {
			return this.load_movement();
		}
		const request_id = (this.request_id || 0) + 1;
		this.request_id = request_id;
		const content = this.page.main.find(".js-dashboard-content");
		content.html(
			`<div class="hr-loading"><span class="hr-spinner"></span>${__("Loading workforce analytics...")}</div>`
		);
		this.page.set_indicator(__("Loading"), "blue");

		if (this.data_mode === "sample") {
			this.render_dashboard(this.sample_data());
			this.page.clear_indicator();
			return;
		}

		try {
			const response = await frappe.call({
				method: "rasiin_hr.rasiin_hr.page.hrm_dashboard.hrm_dashboard.get_employee_hiring_dashboard",
				args: { year: this.year },
			});
			if (request_id !== this.request_id) return;
			if (!response.message) {
				throw new Error(__("The server returned no dashboard data."));
			}
			this.render_dashboard(response.message);
			this.page.clear_indicator();
		} catch (error) {
			if (request_id !== this.request_id) return;
			const message =
				error?._server_messages
					? this.server_error_message(error)
					: error?.message || __("Unable to load the workforce analytics.");
			content.html(`
				<div class="hr-error">
					<i class="fa fa-exclamation-circle"></i>
					<div><strong>${__("Dashboard data could not be loaded")}</strong><span>${frappe.utils.escape_html(message)}</span></div>
				</div>
			`);
			this.page.set_indicator(__("Data error"), "red");
		}
	}

	sample_data() {
		const hires = [6, 5, 7, 5, 8, 6, 3, 3, 3, 3, 3, 2];
		const left = [3, 4, 3, 4, 3, 5, 3, 3, 3, 2, 2, 2];
		const former_salary = [8500, 7800, 9000, 8200, 9500, 8700, 8800, 9000, 8900, 9200, 9500, 9000];
		const new_salary = [9200, 8500, 10000, 9000, 10500, 9800, 9800, 9500, 9800, 10300, 10500, 9800];

		return {
			year: this.year,
			currency: "USD",
			hires: 54,
			left: 37,
			net_change: 17,
			salary_difference: 3250,
			salary_change_percent: 14.7,
			hiring_change_percent: 12,
			turnover_change_percent: 8,
			turnover_rate: 40.7,
			turnover_base: 91,
			is_sample: true,
			months: hires.map((hire_count, index) => {
				const date = new Date(this.year, index, 1);
				return {
					label: date.toLocaleString(undefined, { month: "short" }),
					full_label: date.toLocaleString(undefined, { month: "long" }),
					hires: hire_count,
					left: left[index],
					net_change: hire_count - left[index],
					former_salary: former_salary[index],
					new_salary: new_salary[index],
					salary_difference: new_salary[index] - former_salary[index],
				};
			}),
		};
	}

	server_error_message(error) {
		try {
			const messages = JSON.parse(error._server_messages);
			const first = messages.length ? JSON.parse(messages[0]) : null;
			return first?.message || __("Unable to load the workforce analytics.");
		} catch (parse_error) {
			return error._server_messages;
		}
	}

	render_dashboard(data) {
		const content = this.page.main.find(".js-dashboard-content");
		this.currency = data.currency;
		const salary_difference = data.salary_difference;
		const salary_change = data.salary_change_percent;
		const hiring_change = data.hiring_change_percent;
		const turnover_change = data.turnover_change_percent;
		const total_movement = data.hires + data.left;
		const hire_share = total_movement ? (data.hires / total_movement) * 100 : 0;
		const turnover_share = total_movement ? (data.left / total_movement) * 100 : 0;
		const salary_direction =
			salary_difference === null
				? __("Salary data unavailable")
				: salary_difference === 0
					? __("New and former staff salaries are similar")
					: salary_difference > 0
						? __("New staff salary is higher")
						: __("Former staff salary is higher");
		const salary_description =
			salary_difference === null
				? __("No salary was found for employees who left or joined this year.")
				: `${__("The new employee group averages")} ${this.money(Math.abs(salary_difference), data.currency)} ${salary_difference >= 0 ? __("more") : __("less")} ${__("per month")} (${salary_change === null ? __("percentage unavailable") : this.percent(Math.abs(salary_change))}).`;

		content.html(`
			<div class="hr-data-notice ${data.is_sample ? "hr-data-notice-sample" : "hr-data-notice-live"}" role="note">
				<i class="fa ${data.is_sample ? "fa-info-circle" : "fa-check-circle"}"></i>
				<span>${data.is_sample
					? __("SAMPLE DATA — These figures recreate the reference image and are not real employee or payroll records. The image's $3,250 salary headline does not reconcile with its monthly salary rows.")
					: __("LIVE DATA — Hired and left counts use employee joining and relieving dates. Salary figures compare the latest gross pay of employees who left with that of employees who joined this year.")}</span>
			</div>
			<section class="hr-kpis">
				${this.kpi_card("New Employees (Hired)", data.hires, "fa-users", "blue", this.change_text(hiring_change, __("vs last year")))}
				${this.kpi_card("Employees Left (Resigned)", data.left, "fa-sign-out", "red", this.change_text(turnover_change, __("vs last year")))}
				${this.kpi_card("Net Change", this.signed(data.net_change), "fa-balance-scale", "green", data.net_change >= 0 ? __("More Staff") : __("Fewer Staff"), true)}
				${this.kpi_card("Salary Difference", salary_difference === null ? "-" : this.money(salary_difference, data.currency), "fa-database", "purple", this.change_text(salary_change, __("new vs staff who left")))}
			</section>

			${Array.isArray(data.headcount) ? this.headcount_card(data) : ""}

			<section class="hr-chart-row">
				${this.chart_card("Monthly Hiring vs Employee Turnover", "fa-bar-chart", this.render_chart(data.months, [
					{ key: "hires", label: __("New Hires"), color: "#1681f8" },
					{ key: "left", label: __("Employees Left"), color: "#ff8735" },
				], false))}
				${this.chart_card("Monthly Salary Comparison", "fa-money", this.render_chart(data.months, [
					{ key: "former_salary", label: __("Former Staff Salary"), color: "#1681f8" },
					{ key: "new_salary", label: __("New Staff Salary"), color: "#14c997" },
				], true))}
			</section>

			<section class="hr-bottom-row">
				${this.details_card(data)}
				${this.movement_card(data, hire_share, turnover_share)}
				${this.insights_card(data, salary_direction, salary_description)}
			</section>

			${Array.isArray(data.left_employees) ? this.salary_impact_section(data) : ""}
		`);
	}

	kpi_card(title, value, icon, color, caption, positive = false) {
		return `
			<article class="hr-kpi hr-kpi-${color}">
				<div class="hr-kpi-icon"><i class="fa ${icon}"></i></div>
				<div class="hr-kpi-copy">
					<h2>${__(title)}</h2>
					<strong class="hr-kpi-value">${value}</strong>
					<div class="hr-kpi-caption ${positive ? "is-positive" : ""}">${caption}</div>
				</div>
			</article>`;
	}

	chart_card(title, icon, chart) {
		return `
			<article class="hr-panel hr-chart-panel">
				<header class="hr-panel-title"><i class="fa ${icon}"></i><strong>${__(title)}</strong></header>
				${chart}
			</article>`;
	}

	render_chart(months, series, currency_chart) {
		const width = 720;
		const height = 250;
		const left = 46;
		const right = 10;
		const top = 14;
		const bottom = 36;
		const plot_width = width - left - right;
		const plot_height = height - top - bottom;
		const values = months.flatMap((month) => series.map((item) => month[item.key] || 0));
		const maximum = Math.max(...values, currency_chart ? 1 : 4);
		const step = currency_chart ? Math.pow(10, Math.floor(Math.log10(maximum))) : 1;
		const upper = Math.ceil(maximum / step) * step || 1;
		const group_width = plot_width / Math.max(months.length, 1);
		const bar_width = Math.min(20, group_width * 0.32);
		let svg = `<svg class="hr-bar-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${__("Monthly comparison chart")}">`;

		for (let tick = 0; tick <= 4; tick++) {
			const value = (upper * tick) / 4;
			const y = top + plot_height - (plot_height * tick) / 4;
			svg += `<line class="hr-chart-grid" x1="${left}" y1="${y}" x2="${width - right}" y2="${y}"></line>`;
			svg += `<text class="hr-chart-axis" x="${left - 8}" y="${y + 4}" text-anchor="end">${currency_chart ? this.compact_money(value) : Math.round(value)}</text>`;
		}

		months.forEach((month, index) => {
			const center = left + group_width * (index + 0.5);
			series.forEach((item, series_index) => {
				const value = month[item.key] || 0;
				const bar_height = (value / upper) * plot_height;
				const x = center + (series_index === 0 ? -bar_width - 1 : 1);
				const y = top + plot_height - bar_height;
				svg += `<rect x="${x}" y="${y}" width="${bar_width}" height="${Math.max(bar_height, value ? 1 : 0)}" rx="2" fill="${item.color}"><title>${month.label}: ${item.label} | ${currency_chart ? this.money(value, this.currency) : value}</title></rect>`;
				if (value) {
					svg += `<text class="hr-chart-value" x="${x + bar_width / 2}" y="${Math.max(top + 10, y - 4)}" text-anchor="middle">${currency_chart ? this.compact_money(value) : value}</text>`;
				}
			});
			svg += `<text class="hr-chart-month" x="${center}" y="${height - 10}" text-anchor="middle">${month.label}</text>`;
		});

		svg += "</svg>";
		const legend = series
			.map(
				(item) =>
					`<span class="hr-legend-item"><i style="background:${item.color}"></i>${item.label}</span>`
			)
			.join("");
		return `<div class="hr-chart-legend">${legend}</div><div class="hr-chart-wrap">${svg}</div>`;
	}

	details_card(data) {
		const rows = data.months
			.map(
				(month) => `
					<tr>
						<td>${month.full_label}</td>
						<td>${month.hires}</td>
						<td>${month.left}</td>
						<td class="${month.net_change >= 0 ? "hr-positive" : "hr-negative"}">${this.signed(month.net_change)}</td>
						<td>${this.money(month.former_salary, data.currency)}</td>
						<td>${this.money(month.new_salary, data.currency)}</td>
						<td class="${month.salary_difference >= 0 ? "hr-positive" : "hr-negative"}">${month.salary_difference === null ? "-" : this.money(month.salary_difference, data.currency)}</td>
					</tr>`
			)
			.join("");

		return `
			<article class="hr-panel hr-details-panel">
				<header class="hr-panel-title"><i class="fa fa-table"></i><strong>${__("Monthly Details")}</strong></header>
				<div class="hr-table-scroll">
					<table class="hr-details-table">
						<thead><tr>
							<th>${__("Month")}</th><th>${__("Hired")}</th><th>${__("Left")}</th><th>${__("Net")}</th>
							<th>${__("Former Salary")}</th><th>${__("New Salary")}</th><th>${__("Difference")}</th>
						</tr></thead>
						<tbody>${rows}</tbody>
					</table>
				</div>
			</article>`;
	}

	movement_card(data, hire_share, turnover_share) {
		const new_hire_degrees = (hire_share / 100) * 360;
		return `
			<article class="hr-panel hr-movement-panel">
				<header class="hr-panel-title"><i class="fa fa-pie-chart"></i><strong>${__("Employee Movement")}</strong></header>
				<div class="hr-donut-wrap">
					<div class="hr-donut" style="background:conic-gradient(#1681f8 0deg ${new_hire_degrees}deg, #ff8735 ${new_hire_degrees}deg 360deg)">
						<div class="hr-donut-center"><span>${__("Total")}</span><strong>${data.hires + data.left}</strong></div>
					</div>
				</div>
				<div class="hr-donut-legend">
					<div><i class="hr-dot hr-dot-blue"></i><span>${__("New Hires")}<strong>${data.hires} (${this.percent(hire_share)})</strong></span></div>
					<div><i class="hr-dot hr-dot-orange"></i><span>${__("Employees Left")}<strong>${data.left} (${this.percent(turnover_share)})</strong></span></div>
				</div>
			</article>`;
	}

	insights_card(data, salary_direction, salary_description) {
		return `
			<article class="hr-panel hr-insights-panel">
				<header class="hr-panel-title"><i class="fa fa-lightbulb-o"></i><strong>${__("Key Insights")}</strong></header>
				<div class="hr-insight hr-insight-green">
					<i class="fa fa-line-chart"></i>
					<div><strong>${salary_direction}</strong><span>${salary_description}</span></div>
				</div>
				<div class="hr-insight hr-insight-blue">
					<i class="fa fa-info-circle"></i>
					<div><strong>${__("Employee Turnover Rate")}</strong><span>${this.percent(data.turnover_rate)} (${data.left} ${__("out of")} ${data.turnover_base} ${__("employees")}).</span></div>
				</div>
				<div class="hr-insight hr-insight-purple">
					<i class="fa fa-users"></i>
					<div><strong>${__("Net Growth")}</strong><span>${this.signed(data.net_change)} ${__("employees in")} ${data.year}.</span></div>
				</div>
			</article>`;
	}

	async load_movement() {
		const year = new Date().getFullYear();
		this.mv_from = this.mv_from || `${year}-01-01`;
		this.mv_to = this.mv_to || `${year}-12-31`;
		this.mv_tab = this.mv_tab || "left";
		const request_id = (this.request_id || 0) + 1;
		this.request_id = request_id;
		const content = this.page.main.find(".js-dashboard-content");
		content.html(`<div class="hr-loading"><span class="hr-spinner"></span>${__("Loading employees...")}</div>`);
		try {
			const response = await frappe.call({
				method: "rasiin_hr.rasiin_hr.page.hrm_dashboard.hrm_dashboard.get_staff_movement",
				args: { from_date: this.mv_from, to_date: this.mv_to },
			});
			if (request_id !== this.request_id) return;
			this.mv_data = response.message;
			this.render_movement();
			this.page.clear_indicator();
		} catch (error) {
			if (request_id !== this.request_id) return;
			const message = error?._server_messages
				? this.server_error_message(error)
				: error?.message || __("Unable to load employees.");
			content.html(`
				<div class="hr-error">
					<i class="fa fa-exclamation-circle"></i>
					<div><strong>${__("Employees could not be loaded")}</strong><span>${frappe.utils.escape_html(message)}</span></div>
				</div>`);
		}
	}

	render_movement() {
		const data = this.mv_data;
		const cur = data.currency;
		this.currency = cur;
		const diff = data.salary_difference || 0;
		const content = this.page.main.find(".js-dashboard-content");
		content.html(`
			<div class="hr-mv-filters">
				<label>${__("From")} <input type="date" class="js-mv-from" value="${data.from_date}"></label>
				<label>${__("To")} <input type="date" class="js-mv-to" value="${data.to_date}"></label>
				<button type="button" class="js-mv-preset" data-preset="this">${__("This year")}</button>
				<button type="button" class="js-mv-preset" data-preset="last">${__("Last year")}</button>
				<button type="button" class="js-mv-preset" data-preset="all">${__("All time")}</button>
				<input type="search" class="js-mv-search" placeholder="${__("Search name, ID, department...")}" value="${frappe.utils.escape_html(this.mv_search || "")}">
				<button type="button" class="js-mv-export hr-mv-export"><i class="fa fa-download"></i> ${__("Download Excel (CSV)")}</button>
			</div>
			<section class="hr-impact-strip">
				${this.mini_stat(__("Departures (Baxay)"), data.left_summary.count, __("Total monthly salary they were paid"), this.money(data.left_summary.total_salary, cur), "red")}
				${this.mini_stat(__("Onboarded Staff (Cusub)"), data.new_summary.count, __("Total monthly salary they are paid"), this.money(data.new_summary.total_salary, cur), "blue")}
				${this.mini_stat(__("Average Salary"), "", __("Departures → Onboarded"), `${this.money(data.left_summary.average_salary, cur)} → ${this.money(data.new_summary.average_salary, cur)}`, "purple")}
				${this.mini_stat(__("Salary Difference"), "", diff < 0 ? __("Less monthly payroll (saving)") : diff > 0 ? __("More monthly payroll (extra cost)") : __("No change"), `${diff > 0 ? "+" : ""}${this.money(diff, cur)}`, diff > 0 ? "red" : "green")}
			</section>
			<div class="hr-mv-tabs">
				<button type="button" class="js-mv-tab" data-tab="left"><i class="fa fa-sign-out"></i> ${__("Departures")} (${data.left.length})</button>
				<button type="button" class="js-mv-tab" data-tab="new"><i class="fa fa-user-plus"></i> ${__("Onboarded Staff")} (${data.new.length})</button>
			</div>
			<article class="hr-panel">
				<div class="hr-table-scroll hr-mv-scroll js-mv-table"></div>
			</article>
		`);
		this.render_movement_table();
	}

	movement_rows() {
		const rows = this.mv_data[this.mv_tab] || [];
		const term = (this.mv_search || "").trim().toLowerCase();
		if (!term) return rows;
		return rows.filter((row) =>
			[row.employee, row.employee_name, row.department, row.designation, row.branch, row.reason_for_leaving]
				.filter(Boolean)
				.some((value) => String(value).toLowerCase().includes(term))
		);
	}

	render_movement_table() {
		const is_left = this.mv_tab === "left";
		this.page.main.find(".js-mv-tab").removeClass("is-active");
		this.page.main.find(`.js-mv-tab[data-tab="${this.mv_tab}"]`).addClass("is-active");
		const cur = this.mv_data.currency;
		const esc = (value) => frappe.utils.escape_html(value || "-");
		const date = (value) => (value ? frappe.datetime.str_to_user(value) : "-");
		const rows = this.movement_rows();
		const total = rows.reduce((sum, row) => sum + (row.salary || 0), 0);
		const body = rows.length
			? rows
					.map(
						(row, index) => `
				<tr>
					<td>${index + 1}</td>
					<td><a href="/app/employee/${encodeURIComponent(row.employee)}">${esc(row.employee)}</a></td>
					<td class="hr-mv-name">${esc(row.employee_name)}</td>
					<td>${esc(row.department)}</td>
					<td>${esc(row.designation)}</td>
					<td>${date(row.date_of_joining)}</td>
					${is_left ? `<td>${date(row.relieving_date)}</td>` : ""}
					<td>${row.months_served ?? "-"}</td>
					${is_left ? `<td class="hr-mv-reason">${esc(row.reason_for_leaving)}</td>` : ""}
					<td class="hr-mv-salary">${row.salary === null ? `<span class="text-muted">${__("No salary")}</span>` : this.money(row.salary, cur)}</td>
					<td><small>${row.salary_source ? `${esc(row.salary_source)} · ${esc(row.salary_period)}` : "-"}</small></td>
				</tr>`
					)
					.join("")
			: `<tr><td colspan="${is_left ? 11 : 9}" class="hr-empty-row">${__("No employees found")}</td></tr>`;
		this.page.main.find(".js-mv-table").html(`
			<table class="hr-details-table hr-mv-table">
				<thead><tr>
					<th>#</th>
					<th>${__("Employee ID")}</th>
					<th>${__("Full Name")}</th>
					<th>${__("Department")}</th>
					<th>${__("Designation")}</th>
					<th>${__("Date Joined")}</th>
					${is_left ? `<th>${__("Date Left")}</th>` : ""}
					<th>${__("Months Worked")}</th>
					${is_left ? `<th>${__("Reason for Leaving")}</th>` : ""}
					<th>${is_left ? __("Monthly Salary (was paid)") : __("Monthly Salary")}</th>
					<th>${__("Salary From")}</th>
				</tr></thead>
				<tbody>${body}</tbody>
				<tfoot><tr>
					<th colspan="${is_left ? 9 : 7}">${__("Total")} (${rows.length} ${__("employees")})</th>
					<th>${this.money(total, cur)}</th>
					<th></th>
				</tr></tfoot>
			</table>`);
	}

	export_movement() {
		const is_left = this.mv_tab === "left";
		const header = ["Employee ID", "Full Name", "Department", "Designation", "Date Joined"];
		if (is_left) header.push("Date Left");
		header.push("Months Worked");
		if (is_left) header.push("Reason for Leaving");
		header.push("Monthly Salary", "Salary From", "Salary Period");
		const lines = [header];
		this.movement_rows().forEach((row) => {
			const line = [row.employee, row.employee_name, row.department, row.designation, row.date_of_joining];
			if (is_left) line.push(row.relieving_date);
			line.push(row.months_served);
			if (is_left) line.push(row.reason_for_leaving);
			line.push(row.salary, row.salary_source, row.salary_period);
			lines.push(line);
		});
		const csv = lines
			.map((line) => line.map((value) => `"${String(value ?? "").replace(/"/g, '""')}"`).join(","))
			.join("\r\n");
		const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
		const link = document.createElement("a");
		link.href = URL.createObjectURL(blob);
		link.download = `${is_left ? "departures" : "onboarded_staff"}_${this.mv_data.from_date}_${this.mv_data.to_date}.csv`;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(link.href), 1000);
	}

	headcount_card(data) {
		const rows = data.headcount;
		const sum = (key) => rows.reduce((total, row) => total + (row[key] || 0), 0);
		const totals = {
			active: sum("active"),
			left_total: sum("left_total"),
			inactive: sum("inactive"),
			hired_year: sum("hired_year"),
			left_year: sum("left_year"),
		};
		const all = totals.active + totals.left_total + totals.inactive;
		const left_rate = all ? (totals.left_total / all) * 100 : 0;
		const body = rows
			.map(
				(row) => `
				<tr>
					<td>${frappe.utils.escape_html(row.department)}</td>
					<td class="hr-positive">${row.active}</td>
					<td class="${row.left_total ? "hr-negative" : ""}">${row.left_total}</td>
					<td>${row.inactive}</td>
					<td>${row.active + row.left_total + row.inactive}</td>
					<td>${row.hired_year}</td>
					<td>${row.left_year}</td>
				</tr>`
			)
			.join("");
		return `
			<section class="hr-headcount">
				<div class="hr-headcount-summary">
					${this.mini_stat(__("Active Employees (Jooga)"), "", __("Employees currently working"), totals.active, "green")}
					${this.mini_stat(__("Employees Left (Baxay)"), "", __("All employees marked Left"), totals.left_total, "red")}
					${this.mini_stat(__("Total Ever Employed"), "", `${totals.inactive} ${__("inactive")}`, all, "blue")}
					${this.mini_stat(__("Left Rate"), "", __("Left out of all employees"), this.percent(left_rate), "purple")}
				</div>
				<article class="hr-panel">
					<header class="hr-panel-title"><i class="fa fa-users"></i><strong>${__("Headcount by Department — Active vs Left")}</strong></header>
					<div class="hr-table-scroll hr-people-scroll">
						<table class="hr-details-table hr-headcount-table">
							<thead><tr>
								<th>${__("Department")}</th>
								<th>${__("Active (Jooga)")}</th>
								<th>${__("Left (Baxay)")}</th>
								<th>${__("Inactive")}</th>
								<th>${__("Total")}</th>
								<th>${__("Hired in")} ${data.year}</th>
								<th>${__("Left in")} ${data.year}</th>
							</tr></thead>
							<tbody>${body}</tbody>
							<tfoot><tr>
								<th>${__("Total")}</th>
								<th>${totals.active}</th>
								<th>${totals.left_total}</th>
								<th>${totals.inactive}</th>
								<th>${all}</th>
								<th>${totals.hired_year}</th>
								<th>${totals.left_year}</th>
							</tr></tfoot>
						</table>
					</div>
				</article>
			</section>`;
	}

	salary_impact_section(data) {
		const cur = data.currency;
		const diff = data.payroll_difference || 0;
		const diff_label =
			diff < 0
				? __("Monthly saving (new hires cost less than leavers)")
				: diff > 0
					? __("Extra monthly cost (new hires cost more than leavers)")
					: __("No change in monthly payroll");
		return `
			<section class="hr-impact-strip">
				${this.mini_stat(__("Departures"), data.left, __("Monthly salary they were paid"), this.money(data.left_payroll, cur), "red")}
				${this.mini_stat(__("Onboarded Staff"), data.hires, __("Monthly salary they are paid"), this.money(data.new_payroll, cur), "blue")}
				${this.mini_stat(__("Average Salary"), "", __("Departures vs Onboarded"), `${this.money(data.former_average_salary, cur)} → ${this.money(data.new_average_salary, cur)}`, "purple")}
				${this.mini_stat(__("Payroll Difference"), "", diff_label, `${diff > 0 ? "+" : ""}${this.money(diff, cur)}`, diff > 0 ? "red" : "green")}
			</section>
			<section class="hr-chart-row">
				${this.people_table(__("Departures"), "fa-sign-out", data.left_employees, __("Relieving Date"), cur, data.left_payroll)}
				${this.people_table(__("Onboarded Staff"), "fa-user-plus", data.new_employees, __("Joining Date"), cur, data.new_payroll)}
			</section>`;
	}

	mini_stat(title, count, caption, value, color) {
		return `
			<article class="hr-mini-stat hr-kpi-${color}">
				<span class="hr-mini-title">${title}${count !== "" ? ` <b>(${count})</b>` : ""}</span>
				<strong>${value}</strong>
				<small>${caption}</small>
			</article>`;
	}

	people_table(title, icon, rows, date_label, currency, total) {
		const esc = (value) => frappe.utils.escape_html(value || "-");
		const body = rows.length
			? rows
					.map(
						(row) => `
						<tr>
							<td><a href="/app/employee/${encodeURIComponent(row.employee)}">${esc(row.employee_name)}</a><small>${esc(row.employee)}</small></td>
							<td>${esc(row.designation)}<small>${esc(row.department)}</small></td>
							<td>${frappe.datetime.str_to_user(row.date)}</td>
							<td>${row.salary === null ? `<span class="text-muted">${__("No salary")}</span>` : this.money(row.salary, currency)}</td>
						</tr>`
					)
					.join("")
			: `<tr><td colspan="4" class="hr-empty-row">${__("No employees for this year")}</td></tr>`;
		return `
			<article class="hr-panel">
				<header class="hr-panel-title"><i class="fa ${icon}"></i><strong>${title} (${rows.length})</strong></header>
				<div class="hr-table-scroll hr-people-scroll">
					<table class="hr-details-table hr-people-table">
						<thead><tr><th>${__("Employee")}</th><th>${__("Designation")}</th><th>${date_label}</th><th>${__("Monthly Salary")}</th></tr></thead>
						<tbody>${body}</tbody>
						<tfoot><tr><th colspan="3">${__("Total monthly salary")}</th><th>${this.money(total, currency)}</th></tr></tfoot>
					</table>
				</div>
			</article>`;
	}

	async load_pnl(refresh = false, attempt = 0, poll_id = null) {
		const request_id = poll_id || (this.request_id || 0) + 1;
		if (!poll_id) this.request_id = request_id;
		if (request_id !== this.request_id) return;
		const content = this.page.main.find(".js-dashboard-content");
		if (attempt === 0) {
			content.html(
				`<div class="hr-loading"><span class="hr-spinner"></span>${__("Calculating income and expenses from the ledger. This can take up to a minute the first time...")}</div>`
			);
			this.page.set_indicator(__("Calculating"), "blue");
		}
		try {
			const response = await frappe.call({
				method: "rasiin_hr.rasiin_hr.page.hrm_dashboard.hrm_dashboard.get_hospital_profit_and_loss",
				args: { year: this.year, company: this.company, refresh: refresh ? 1 : 0 },
			});
			if (request_id !== this.request_id) return;
			const result = response.message || {};
			this.fill_companies(result.companies, result.company || result.data?.company);
			if (result.status === "ready") {
				this.render_pnl(result.data);
				this.page.clear_indicator();
				return;
			}
			if (attempt >= 60) {
				throw new Error(__("The calculation is taking too long. Try again in a few minutes."));
			}
			setTimeout(() => this.load_pnl(false, attempt + 1, request_id), 5000);
		} catch (error) {
			if (request_id !== this.request_id) return;
			const message = error?._server_messages
				? this.server_error_message(error)
				: error?.message || __("Unable to load profit and loss.");
			content.html(`
				<div class="hr-error">
					<i class="fa fa-exclamation-circle"></i>
					<div><strong>${__("Profit & Loss could not be loaded")}</strong><span>${frappe.utils.escape_html(message)}</span></div>
				</div>`);
			this.page.set_indicator(__("Data error"), "red");
		}
	}

	fill_companies(companies, selected) {
		if (!companies || !companies.length) return;
		if (selected) this.company = selected;
		const select = this.page.main.find(".js-dashboard-company");
		if (select.children().length !== companies.length) {
			select.html(
				companies
					.map((name) => `<option value="${frappe.utils.escape_html(name)}">${frappe.utils.escape_html(name)}</option>`)
					.join("")
			);
		}
		select.val(this.company);
	}

	render_pnl(data) {
		const content = this.page.main.find(".js-dashboard-content");
		const cur = data.currency;
		this.currency = cur;
		const is_profit = data.net_profit >= 0;
		const active_months = data.months.filter((month) => month.has_activity);
		const rows = data.months
			.map(
				(month) => `
				<tr>
					<td>${month.full_label}</td>
					<td>${this.money(month.income, cur)}</td>
					<td>${this.money(month.expense, cur)}</td>
					<td>${this.money(month.payroll, cur)}</td>
					<td class="${month.net >= 0 ? "hr-positive" : "hr-negative"}">${month.net > 0 ? "+" : ""}${this.money(month.net, cur)}</td>
					<td>${!month.has_activity
						? `<span class="hr-badge hr-badge-muted">${__("No entries")}</span>`
						: month.net >= 0
							? `<span class="hr-badge hr-badge-profit">${__("Profit")}</span>`
							: `<span class="hr-badge hr-badge-loss">${__("Loss")}</span>`}</td>
				</tr>`
			)
			.join("");
		const net_series = data.months.map((month) => ({
			label: month.label,
			profit: month.net > 0 ? month.net : 0,
			loss: month.net < 0 ? -month.net : 0,
		}));

		content.html(`
			<div class="hr-pnl-banner ${is_profit ? "is-profit" : "is-loss"}">
				<i class="fa ${is_profit ? "fa-arrow-circle-up" : "fa-arrow-circle-down"}"></i>
				<div>
					<strong>${is_profit
						? __("{0} is making a PROFIT in {1}", [frappe.utils.escape_html(data.company), data.year])
						: __("{0} is making a LOSS in {1}", [frappe.utils.escape_html(data.company), data.year])}</strong>
					<span>${is_profit ? __("Net profit") : __("Net loss")}: ${this.money(Math.abs(data.net_profit), cur)}
						· ${__("{0} profit months, {1} loss months", [data.profit_months, data.loss_months])}
						· ${__("Updated")} ${frappe.datetime.prettyDate(data.generated_at)}</span>
				</div>
			</div>
			<section class="hr-kpis">
				${this.kpi_card("Total Income", this.money(data.total_income, cur), "fa-arrow-down", "green", __("Revenue booked in the ledger"))}
				${this.kpi_card("Total Expenses", this.money(data.total_expense, cur), "fa-arrow-up", "red", __("Costs booked in the ledger"))}
				${this.kpi_card(is_profit ? "Net Profit" : "Net Loss", this.money(Math.abs(data.net_profit), cur), "fa-balance-scale", is_profit ? "blue" : "red", data.profit_margin === null ? "-" : `${__("Profit margin")}: ${this.percent(data.profit_margin)}`)}
				${this.kpi_card("Staff Salaries", this.money(data.total_payroll, cur), "fa-users", "purple", data.payroll_share === null ? "-" : `${this.percent(data.payroll_share)} ${__("of all expenses")}`)}
			</section>
			<section class="hr-chart-row">
				${this.chart_card("Monthly Income vs Expenses", "fa-bar-chart", this.render_chart(data.months, [
					{ key: "income", label: __("Income"), color: "#14c997" },
					{ key: "expense", label: __("Expenses"), color: "#ff6b5f" },
				], true))}
				${this.chart_card("Monthly Profit / Loss", "fa-line-chart", this.render_chart(net_series, [
					{ key: "profit", label: __("Profit"), color: "#1681f8" },
					{ key: "loss", label: __("Loss"), color: "#e5484d" },
				], true))}
			</section>
			<section class="hr-pnl-bottom">
				<article class="hr-panel">
					<header class="hr-panel-title"><i class="fa fa-table"></i><strong>${__("Monthly Profit & Loss")}</strong></header>
					<div class="hr-table-scroll hr-people-scroll">
						<table class="hr-details-table">
							<thead><tr><th>${__("Month")}</th><th>${__("Income")}</th><th>${__("Expenses")}</th><th>${__("Salaries")}</th><th>${__("Net")}</th><th>${__("Status")}</th></tr></thead>
							<tbody>${rows}</tbody>
							<tfoot><tr><th>${__("Total")}</th><th>${this.money(data.total_income, cur)}</th><th>${this.money(data.total_expense, cur)}</th><th>${this.money(data.total_payroll, cur)}</th>
								<th class="${is_profit ? "hr-positive" : "hr-negative"}">${this.money(data.net_profit, cur)}</th><th></th></tr></tfoot>
						</table>
					</div>
				</article>
				${this.account_bars(__("Top Expenses"), "fa-arrow-up", data.top_expenses, "#ff6b5f", cur)}
				${this.account_bars(__("Top Income Sources"), "fa-arrow-down", data.top_income, "#14c997", cur)}
			</section>
			${active_months.length < 12 ? `<div class="hr-data-notice hr-data-notice-live"><i class="fa fa-info-circle"></i><span>${__("Months marked \"No entries\" or with very small totals may not be fully posted in the ledger yet.")}</span></div>` : ""}
		`);
	}

	account_bars(title, icon, rows, color, currency) {
		const max = Math.max(...rows.map((row) => row.amount), 1);
		const body = rows.length
			? rows
					.map(
						(row) => `
					<div class="hr-acct-row">
						<div class="hr-acct-head"><span>${frappe.utils.escape_html(row.account)}</span><strong>${this.money(row.amount, currency)}</strong></div>
						<div class="hr-acct-track"><i style="width:${Math.max((row.amount / max) * 100, 1)}%;background:${color}"></i></div>
					</div>`
					)
					.join("")
			: `<div class="hr-empty-row">${__("No entries")}</div>`;
		return `
			<article class="hr-panel">
				<header class="hr-panel-title"><i class="fa ${icon}"></i><strong>${title}</strong></header>
				<div class="hr-acct-list">${body}</div>
			</article>`;
	}

	change_text(value, suffix) {
		if (value === null || value === undefined) {
			return `<span class="hr-change-neutral">${__("No prior-year data")}</span>`;
		}
		const is_positive = value >= 0;
		return `<span class="${is_positive ? "hr-change-up" : "hr-change-down"}"><i class="fa ${is_positive ? "fa-arrow-up" : "fa-arrow-down"}"></i> ${this.percent(Math.abs(value))}</span> ${suffix}`;
	}

	money(value, currency) {
		if (value === null || value === undefined) return "-";
		return frappe.format(value, { fieldtype: "Currency", options: currency || undefined });
	}

	compact_money(value) {
		if (!value) return "0";
		if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}K`;
		return Math.round(value).toString();
	}

	percent(value) {
		return `${Number(value || 0).toFixed(1)}%`;
	}

	signed(value) {
		return value > 0 ? `+${value}` : `${value}`;
	}
};

frappe.pages["hrm-dashboard"].on_page_load = function (wrapper) {
	const view = frappe.route_options && frappe.route_options.view;
	frappe.route_options = null;
	wrapper.hr_dashboard = new rasiin_hr.HRAnalyticsDashboard(wrapper, { view });
};

frappe.pages["hrm-dashboard"].on_page_show = function (wrapper) {
	const view = frappe.route_options && frappe.route_options.view;
	if (view && wrapper.hr_dashboard) {
		frappe.route_options = null;
		wrapper.hr_dashboard.set_view(view);
	}
};
