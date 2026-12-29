// Copyright (c) 2026, Rasiin and contributors
// For license information, please see license.txt

frappe.listview_settings['Hr assignment'] = {
    add_fields: ['status', 'docstatus'],

    get_indicator(doc) {
        const colors = {
            'Draft': 'gray',
            'Queued': 'orange',
            'In Progress': 'orange',
            'Completed': 'green',
            'Failed': 'red',
            'Cancelled': 'red'
        };
        const status = doc.status || 'Draft';
        return [__(status), colors[status] || 'gray', 'status,=,' + status];
    }
};
