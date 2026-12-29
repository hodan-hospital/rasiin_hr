// Copyright (c) 2026, Rasiin and contributors
// For license information, please see license.txt

const METHODS = 'rasiin_hr.rasiin_hr.doctype.hr_assignment.hr_assignment.';
const LEAVE_FIELDS = ['annual_leave', 'sick_leave', 'marriage_leave', 'maternity_leave'];

frappe.ui.form.on('Hr assignment', {

    onload(frm) {
        if (frm.is_new() && !(frm.doc.hr || []).length) {
            // a new document starts on the current year and lists the employees without leave in it
            const year = String(new Date().getFullYear());
            const years = (frm.fields_dict.fiscal_year.df.options || '').split('\n');

            if (!frm.doc.fiscal_year && !frm.doc.from_date && years.includes(year)) {
                frm.doc.fiscal_year = year;
                frm.doc.from_date = year + '-01-01';
                frm.doc.to_date = year + '-12-31';
                frm.refresh_fields(['fiscal_year', 'from_date', 'to_date']);
            }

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

        frm.add_custom_button(__('Preview'), () => show_preview(frm));
    },

    // the year sets the period: 1 January to 31 December
    fiscal_year(frm) {
        const year = cint(frm.doc.fiscal_year);
        if (!year) return;

        frm.set_value('from_date', year + '-01-01');
        frm.set_value('to_date', year + '-12-31');
    },

    // the days depend on the period (new joiners get a share), so the list follows the dates
    // (a new period means new days for everyone, so the table is rebuilt)
    from_date(frm) {
        frm.hr_rebuild = true;
        load_active_employees(frm);
    },

    to_date(frm) {
        frm.hr_rebuild = true;
        load_active_employees(frm);
    },

    // optional filters: a different department or branch is a different list, so the table is rebuilt
    department(frm) {
        frm.hr_rebuild = true;
        load_active_employees(frm);
    },

    branch(frm) {
        frm.hr_rebuild = true;
        load_active_employees(frm);
    },

    // Ticking the box drops employees who already have a leave allocation;
    // unticking it brings the rest of the active employees back.
    only_non_allocated_employee(frm) {
        load_active_employees(frm);
    },

});

// a row added by hand: its days come from Hr Assignment Settings (pro-rata for a new joiner, no maternity for men)
frappe.ui.form.on('Hr assigment TABLE', {
    employee(frm, cdt, cdn) {
        const row = locals[cdt][cdn];
        if (!row.employee) return;

        frappe.call({
            method: METHODS + 'get_employee_leave_days',
            args: { employee: row.employee, from_date: frm.doc.from_date, to_date: frm.doc.to_date }
        }).then(r => {
            LEAVE_FIELDS.forEach(field => {
                frappe.model.set_value(cdt, cdn, field, (r.message || {})[field] || 0);
            });
        });
    }
});

// What a submit would do. Nothing is saved: the server makes the allocations and undoes them.
function show_preview(frm) {
    if (!(frm.doc.hr || []).length) {
        frappe.msgprint(__('Add at least one employee first'));
        return;
    }

    frappe.call({
        doc: frm.doc,
        method: 'preview',
        freeze: true,
        freeze_message: __('Checking...')
    }).then(r => {
        const p = r.message;
        if (!p) return;
        const esc = frappe.utils.escape_html;

        const rows = p.leave_types.map(t =>
            `<tr><td>${esc(__(t.leave_type))}</td><td class="text-right">${t.create}</td>` +
            `<td class="text-right">${format_number(t.days, null, 2)}</td><td class="text-right">${t.skip}</td></tr>`
        ).join('');

        let notes = '';
        if (p.carry_forward) {
            notes += `<p class="text-muted">${__('Unused Annual Leave of the previous period is added on top (carry forward is on).')}</p>`;
        }
        if (p.background) {
            notes += `<p class="text-muted">${__('More than 100 employees: on submit the allocations are created in the background, and the full check of every row happens then.')}</p>`;
        }

        let errors = '';
        if (p.error_count) {
            errors = `<div class="alert alert-danger"><b>${__('{0} allocations would be refused, so nothing would be created:', [p.error_count])}</b><br>` +
                p.errors.map(e => esc(e)).join('<br>') + '</div>';
        } else if (p.full_check) {
            errors = `<div class="alert alert-success">${__('Every row was checked: no problems found.')}</div>`;
        }

        frappe.msgprint({
            title: __('Preview: {0} employees', [p.employees]),
            wide: true,
            message:
                `<p>${__('Submitting would create <b>{0}</b> leave allocations and skip <b>{1}</b> (the employee already has that leave type in the period).', [p.create, p.skip])}</p>` +
                `<table class="table table-bordered table-sm"><thead><tr><th>${__('Leave Type')}</th><th class="text-right">${__('To Create')}</th>` +
                `<th class="text-right">${__('Total Days')}</th><th class="text-right">${__('Skipped')}</th></tr></thead><tbody>${rows}</tbody></table>` +
                errors + notes + `<p class="text-muted">${__('Nothing was saved.')}</p>`
        });
    });
}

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

// Fills the table from the server: active employees with their days for the period.
// With "Only Non Allocated Employee", employees who already have leave in the period are
// dropped from the table and not added. Days typed by hand in existing rows are kept,
// unless the dates changed: then the whole table is rebuilt for the new period.
const load_active_employees = frappe.utils.debounce(function (frm) {
    if (frm.doc.docstatus !== 0 || !frm.doc.from_date || !frm.doc.to_date) return;

    frappe.call({
        method: METHODS + 'get_employees',
        args: {
            from_date: frm.doc.from_date,
            to_date: frm.doc.to_date,
            only_non_allocated: frm.doc.only_non_allocated_employee ? 1 : 0,
            department: frm.doc.department || null,
            branch: frm.doc.branch || null
        },
        freeze: true,
        freeze_message: __('Loading employees...')
    }).then(r => {
        const data = r.message || {};
        const allocated = new Set(data.allocated || []);
        let changed = false;

        // the period changed: the days in the old rows belong to the old period
        if (frm.hr_rebuild) {
            frm.hr_rebuild = false;
            if ((frm.doc.hr || []).length) {
                frm.clear_table('hr');
                changed = true;
            }
        }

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

        const existing = new Set((frm.doc.hr || []).map(row => row.employee));

        (data.rows || []).forEach(row => {
            if (existing.has(row.employee)) return;

            frm.add_child('hr', row);
            changed = true;
        });

        frm.refresh_field('hr');

        if (changed) {
            frm.dirty();
        }
    });
}, 300);
