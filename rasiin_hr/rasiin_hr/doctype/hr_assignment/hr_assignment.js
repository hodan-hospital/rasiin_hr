// Copyright (c) 2026, Rasiin and contributors
// For license information, please see license.txt

const DEFAULT_LEAVES = {
    annual_leave: 26,
    sick_leave: 12,
    marriage_leave: 9,
    maternity_leave: 26
};

frappe.ui.form.on('Hr assignment', {

    onload(frm) {
        if (frm.is_new() && !(frm.doc.hr || []).length) {
            load_active_employees(frm);
        }
    },

    refresh(frm) {
        show_status(frm);

        if (frm.doc.docstatus === 1) {
            frm.add_custom_button(__('View Leave Allocations'), () => {
                frappe.set_route('List', 'Leave Allocation', {
                    description: 'Hr assignment: ' + frm.doc.name
                });
            });

            if (frm.doc.status === 'Failed' && frm.perm[0] && frm.perm[0].submit) {
                frm.add_custom_button(__('Retry'), () => {
                    frm.call('retry').then(() => frm.reload_doc());
                }).addClass('btn-primary');
            }
        }

        // submitted / cancelled documents are read only
        if (frm.doc.docstatus !== 0) return;

        frm.add_custom_button(__('Get Active Employees'), () => {
            load_active_employees(frm);
        });
    },

    // the year sets the period: 1 January to 31 December
    fiscal_year(frm) {
        const year = cint(frm.doc.fiscal_year);
        if (!year) return;

        frm.set_value('from_date', year + '-01-01');
        frm.set_value('to_date', year + '-12-31');
    },

    // Ticking the box drops employees who already have a leave allocation;
    // unticking it brings the rest of the active employees back.
    only_non_allocated_employee(frm) {
        load_active_employees(frm);
    },

    from_date(frm) {
        if (frm.doc.only_non_allocated_employee) {
            load_active_employees(frm);
        }
    },

    to_date(frm) {
        if (frm.doc.only_non_allocated_employee) {
            load_active_employees(frm);
        }
    },

    hr_add(frm, cdt, cdn) {
        const row = locals[cdt][cdn];

        // defaults for a new row only: a 0 typed by the user stays 0 (no allocation of that leave type)
        Object.entries(DEFAULT_LEAVES).forEach(([field, value]) => {
            if (row[field] === undefined || row[field] === null || row[field] === '') {
                row[field] = value;
            }
        });

        frm.refresh_field('hr');
    }
});

// a row added by hand: Maternity Leave is for female staff only
frappe.ui.form.on('Hr assigment TABLE', {
    employee(frm, cdt, cdn) {
        const row = locals[cdt][cdn];
        if (!row.employee) return;

        frappe.db.get_value('Employee', row.employee, 'gender').then(r => {
            const gender = r.message && r.message.gender;
            frappe.model.set_value(cdt, cdn, 'maternity_leave', gender === 'Male' ? 0 : DEFAULT_LEAVES.maternity_leave);
        });
    }
});

function show_status(frm) {
    const doc = frm.doc;
    let message = null;
    let color = 'blue';

    if (doc.docstatus === 0) {
        message = __('Submitting creates one Leave Allocation per employee for each leave type with days above 0, for {0} to {1}. Employees who already have that leave type in the period are skipped.', [
            doc.from_date ? frappe.datetime.str_to_user(doc.from_date) : __('From Date'),
            doc.to_date ? frappe.datetime.str_to_user(doc.to_date) : __('To Date')
        ]);
    } else if (doc.status === 'Queued' || doc.status === 'In Progress') {
        message = __('The leave allocations are being created in the background. This page updates when it is done.');
        color = 'orange';
    } else if (doc.status === 'Failed') {
        message = __('The leave allocations could not be created and nothing was saved. See Errors below; fix the cause and press Retry, or cancel and amend this document.');
        color = 'red';
    } else if (doc.status === 'Completed') {
        message = __('{0} leave allocations created, {1} skipped because the employee already had that leave type.', [
            cint(doc.allocations_created), cint(doc.allocations_skipped)
        ]);
        color = 'green';
    }

    if (message) frm.set_intro(message, color);
}

// Employees holding a submitted Leave Allocation that overlaps the
// From Date - To Date of this document (any allocation at all when the
// dates are empty). Empty set when the checkbox is off.
function get_allocated_employees(frm) {
    if (!frm.doc.only_non_allocated_employee) {
        return Promise.resolve(new Set());
    }

    const filters = { docstatus: 1 };

    if (frm.doc.to_date) {
        filters.from_date = ['<=', frm.doc.to_date];
    }

    if (frm.doc.from_date) {
        filters.to_date = ['>=', frm.doc.from_date];
    }

    return frappe.db.get_list('Leave Allocation', {
        filters: filters,
        fields: ['employee'],
        limit: 0
    }).then(rows => new Set(rows.map(row => row.employee)));
}

function load_active_employees(frm) {

    Promise.all([
        frappe.db.get_list('Employee', {
            filters: {
                status: 'Active'
            },
            fields: ['name', 'employee_name', 'gender'],
            order_by: 'employee_name asc',
            limit: 0
        }),
        get_allocated_employees(frm)
    ]).then(([list, allocated]) => {

        let changed = false;

        // remove rows of employees that already have an allocation
        if (allocated.size) {
            const rows = frm.doc.hr || [];
            const keep = rows.filter(row => !allocated.has(row.employee));

            if (keep.length !== rows.length) {
                rows.filter(row => allocated.has(row.employee))
                    .forEach(row => frappe.model.clear_doc(row.doctype, row.name));

                keep.forEach((row, i) => {
                    row.idx = i + 1;
                });

                frm.doc.hr = keep;
                changed = true;
            }
        }

        const existing = new Set(
            (frm.doc.hr || []).map(row => row.employee)
        );

        list.forEach(emp => {

            if (existing.has(emp.name) || allocated.has(emp.name)) return;

            frm.add_child('hr', {
                employee: emp.name,
                employee_name: emp.employee_name,
                ...DEFAULT_LEAVES,
                // Maternity Leave is for female staff only
                maternity_leave: emp.gender === 'Male' ? 0 : DEFAULT_LEAVES.maternity_leave
            });

            changed = true;
        });

        frm.refresh_field('hr');

        if (changed) {
            frm.dirty();
        }
    });
}
