// Thin fetch wrapper. Errors throw Error(message) with .status.

async function call(method, path, body, headers = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'X-Requested-With': 'fetch', ...(body !== undefined && !(body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401 && !path.endsWith('/login')) dispatchEvent(new Event('auth:required'));
    throw Object.assign(new Error(data?.error ?? `Request failed (${res.status})`), { status: res.status });
  }
  return data;
}

const qs = params => {
  const p = new URLSearchParams(Object.entries(params ?? {}).filter(([, v]) => v != null && v !== ''));
  return p.size ? `?${p}` : '';
};

export const api = {
  get: (path, params) => call('GET', path + qs(params)),
  post: (path, body) => call('POST', path, body ?? {}),
  put: (path, body) => call('PUT', path, body ?? {}),
  del: path => call('DELETE', path),

  /** { rows, total } */
  list: (entity, params) => call('GET', `/api/e/${entity}${qs(params)}`),
  one: (entity, id) => call('GET', `/api/e/${entity}/${id}`),
  /** create when data.id is empty, else update */
  save: (entity, data) => (data.id ? call('PUT', `/api/e/${entity}/${data.id}`, data) : call('POST', `/api/e/${entity}`, data)),
  remove: (entity, id) => call('DELETE', `/api/e/${entity}/${id}`),
  options: (entity, params) => call('GET', `/api/options/${entity}${qs(params)}`),

  files: params => call('GET', `/api/files${qs(params)}`),
  upload: (file, { entity, record_id, category, name }) =>
    call('POST', `/api/files${qs({ entity, record_id, category, name: name ?? file.name })}`, file, { 'Content-Type': file.type || 'application/octet-stream' }),
  /** Read a document and get suggested form values: { values, engine, filled } (nothing is saved). */
  extract: (file, entity) => call('POST', `/api/extract${qs({ entity, name: file.name })}`, file, { 'Content-Type': file.type || 'application/octet-stream' }),
  fileUrl: (id, download) => `/api/files/${id}/raw${download ? '?download' : ''}`,
};
