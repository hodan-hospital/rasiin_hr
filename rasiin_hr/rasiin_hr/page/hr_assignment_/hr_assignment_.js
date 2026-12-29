// The Hr assignment form code lives in the doctype (doctype/hr_assignment). This page only opens its list.
frappe.pages['hr-assignment-'].on_page_load = function () {
	frappe.set_route('List', 'Hr assignment');
};
