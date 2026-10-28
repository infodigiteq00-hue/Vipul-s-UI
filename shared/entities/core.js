import { entity, text, choice, bool, int, ref } from '../schema.js';
import { ROLES } from '../roles.js';

export const users = entity({
  name: 'users', module: 'core', label: 'User', prefix: 'USR', display: 'name', sort: 'name',
  fields: {
    name: text('Name', { required: true }),
    username: text('Username', { required: true, help: 'Used to sign in' }),
    role: choice('Role', Object.keys(ROLES), { required: true, labels: ROLES }),
    phone: text('Phone'),
    email: text('Email'),
    active: bool('Active', { default: 1 }),
  },
  list: ['code', 'name', 'username', 'role', 'phone', 'active'],
});

// Module 29 — every upload, at any stage, lives here and is linked to its record and its order/project.
export const documents = entity({
  name: 'documents', module: 'core', label: 'Document', prefix: 'DOC', display: 'name',
  fields: {
    entity: text('Entity', { readonly: true }),
    record_id: int('Record', { readonly: true }),
    order_id: ref('orders', 'Project / PO', { readonly: true }),
    category: text('Category', { readonly: true }),
    name: text('File name', { readonly: true }),
    mime: text('Type', { readonly: true }),
    size: int('Size', { readonly: true }),
    uploaded_by: ref('users', 'Uploaded by', { readonly: true }),
  },
  list: ['name', 'category', 'entity', 'order_id', 'uploaded_by', 'created_at'],
});
