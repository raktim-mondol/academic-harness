/**
 * Drugs@FDA, as openFDA publishes it: US drug applications (NDA, ANDA, BLA),
 * their products, and their submission history.
 *
 * Keyless REST at api.fda.gov/drug/drugsfda. OPENFDA_API_KEY only raises the
 * quota. A 404 is no match. Generic-name and class filters use the harmonized
 * block, so applications without one are invisible to those filters. Only a
 * submission status of AP is an approval. This is not medical advice.
 */
import { defineTool } from 'ah-dsh-tools'
import { resolveEnv } from './credential-env.js'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://api.fda.gov/drug/drugsfda.json'
const ACTIONS = ['search', 'application', 'count', 'classes', 'equivalents', 'statistics']
const SEARCH_TYPES = ['and', 'or']
const CLASS_TYPES = ['epc', 'moa', 'cs', 'pe']
const MARKETING = ['Prescription', 'Over-the-counter', 'Discontinued', 'None (Tentative Approval)']
const APP_NUMBER = /^(NDA|ANDA|BLA)\d{6}$/
const COUNT_FIELDS = {
  sponsor_name: 'sponsor_name',
  application_number: 'application_number',
  dosage_form: 'products.dosage_form.exact',
  route: 'products.route.exact',
  marketing_status: 'products.marketing_status',
  te_code: 'products.te_code',
  pharm_class_epc: 'openfda.pharm_class_epc.exact',
  pharm_class_moa: 'openfda.pharm_class_moa.exact',
  pharm_class_cs: 'openfda.pharm_class_cs.exact',
  pharm_class_pe: 'openfda.pharm_class_pe.exact',
}
const CLASS_FIELDS = {
  epc: 'openfda.pharm_class_epc.exact',
  moa: 'openfda.pharm_class_moa.exact',
  cs: 'openfda.pharm_class_cs.exact',
  pe: 'openfda.pharm_class_pe.exact',
}
const OPENFDA_LISTS = [
  ['openfda_generic_name', 'generic_name'],
  ['openfda_brand_name', 'brand_name'],
  ['openfda_manufacturer_name', 'manufacturer_name'],
  ['openfda_substance_name', 'substance_name'],
  ['openfda_unii', 'unii'],
  ['openfda_rxcui', 'rxcui'],
  ['openfda_product_ndc', 'product_ndc'],
  ['openfda_pharm_class_epc', 'pharm_class_epc'],
  ['openfda_pharm_class_moa', 'pharm_class_moa'],
  ['openfda_pharm_class_cs', 'pharm_class_cs'],
  ['openfda_pharm_class_pe', 'pharm_class_pe'],
]
const MAX_RECORDS = 100
const MAX_BUCKETS = 1000
const NOT_ADVICE = 'Do not rely on openFDA to make decisions regarding medical care. These records are not medical advice.'

function bad(message) {
  const error = new Error(message)
  error.code = 'validation'
  throw error
}

function remote(payload) {
  const error = new Error(payload.error)
  error.code = 'remote'
  error.payload = payload
  throw error
}

function client(deps) {
  return deps?.fetchJson || fetchJson
}

function pace(deps, keyed) {
  const test = Boolean(deps?.fetchJson)
  return getLimiter(test ? 'drugsfda:test' : 'openfda', { minIntervalMs: test ? 0 : (keyed ? 250 : 1000) })
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

function phrase(value, name) {
  if (value == null || value === '') return null
  const text = String(value).trim()
  if (!text) bad(`${name} must be non-empty when provided`)
  if (/["\\]/.test(text)) bad(`${name} must not contain quotes`)
  return text
}

function enumValue(value, name, allowed) {
  const text = phrase(value, name)
  if (text == null) return null
  const hit = allowed.find((item) => item.toLowerCase() === text.toLowerCase())
  if (!hit) bad(`${name} must be one of ${allowed.join(', ')}`)
  return hit
}

function ymd(value, name) {
  const text = phrase(value, name)
  if (text == null) return null
  const digits = text.replace(/-/g, '')
  if (!/^\d{8}$/.test(digits)) bad(`${name} must be YYYY-MM-DD or YYYYMMDD`)
  return digits
}

function isoDate(value) {
  const text = String(value || '')
  const match = text.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (match) return `${match[1]}-${match[2]}-${match[3]}`
  return text || null
}

function quote(field, value) {
  return `${field}:"${value}"`
}

function publicUrl(url) {
  return url.replace(/([?&])api_key=[^&]*&?/, '$1').replace(/[?&]$/, '')
}

function openfdaList(block, key) {
  if (!block || !Object.prototype.hasOwnProperty.call(block, key)) return null
  const value = block[key]
  if (!Array.isArray(value)) return null
  return value.map((item) => String(item)).filter(Boolean).sort()
}

function applicationRecord(raw) {
  const products = (Array.isArray(raw?.products) ? raw.products : []).map((product) => ({
    product_number: product.product_number || null,
    brand_name: product.brand_name || null,
    dosage_form: product.dosage_form || null,
    route: product.route || null,
    marketing_status: product.marketing_status || null,
    te_code: product.te_code || null,
    reference_drug: product.reference_drug || null,
    reference_standard: product.reference_standard || null,
    active_ingredients: (Array.isArray(product.active_ingredients) ? product.active_ingredients : []).map((item) => ({
      name: item.name || null,
      strength: item.strength || null,
    })),
  })).sort((a, b) => String(a.product_number || '').localeCompare(String(b.product_number || '')))
  const submissions = (Array.isArray(raw?.submissions) ? raw.submissions : []).map((item) => ({
    submission_type: item.submission_type || null,
    submission_number: item.submission_number || null,
    submission_status: item.submission_status || null,
    submission_status_date: isoDate(item.submission_status_date),
    submission_class_code: item.submission_class_code || null,
    submission_class_code_description: item.submission_class_code_description || null,
    review_priority: item.review_priority || null,
  })).sort((a, b) => String(b.submission_status_date || '').localeCompare(String(a.submission_status_date || '')))
  const original = submissions.find((item) => item.submission_type === 'ORIG' && item.submission_status === 'AP')
  const record = {
    application_number: raw?.application_number || null,
    sponsor_name: raw?.sponsor_name || null,
    original_approval: original?.submission_status_date || null,
    efficacy_supplement_count: submissions.filter((item) => item.submission_type === 'SUPPL' && item.submission_status === 'AP' && item.submission_class_code === 'EFFICACY').length,
    products,
    submissions,
  }
  for (const [out, src] of OPENFDA_LISTS) record[out] = openfdaList(raw?.openfda, src)
  return record
}

function ingredientKey(product) {
  const names = (product.active_ingredients || []).map((item) => String(item.name || '').trim().toUpperCase()).filter(Boolean)
  return [...new Set(names)].sort()
}

function filtersOf(args) {
  const brand = phrase(args.brand, 'brand')
  const generic = phrase(args.generic, 'generic')
  const ingredient = phrase(args.active_ingredient, 'active_ingredient')
  const sponsor = phrase(args.sponsor, 'sponsor')
  const status = enumValue(args.marketing_status, 'marketing_status', MARKETING)
  const form = phrase(args.dosage_form, 'dosage_form')
  const route = phrase(args.route, 'route')
  const pharm = phrase(args.pharm_class, 'pharm_class')
  const classType = enumValue(args.pharm_class_type || (pharm ? 'epc' : null), 'pharm_class_type', CLASS_TYPES)
  const clauses = []
  if (brand) clauses.push(quote('products.brand_name', brand))
  if (generic) clauses.push(quote('openfda.generic_name', generic))
  if (ingredient) clauses.push(quote('products.active_ingredients.name', ingredient))
  if (sponsor) clauses.push(quote('sponsor_name', sponsor))
  if (status) clauses.push(quote('products.marketing_status', status))
  if (form) clauses.push(quote('products.dosage_form', form))
  if (route) clauses.push(quote('products.route', route))
  if (pharm) clauses.push(quote(CLASS_FIELDS[classType].replace(/\.exact$/, ''), pharm))
  return clauses
}

function rawSearch(value) {
  if (value == null || value === '') return null
  const text = String(value).trim()
  if (!text) bad('raw_search must be non-empty when provided')
  return text.replace(/\+/g, ' ')
}

function searchExpression(args) {
  const raw = rawSearch(args.raw_search)
  if (raw) return raw
  const clauses = filtersOf(args)
  const from = ymd(args.submission_date_from, 'submission_date_from')
  const to = ymd(args.submission_date_to, 'submission_date_to')
  if (!clauses.length && !from && !to) bad('search needs a filter, a submission date, or raw_search')
  const mode = enumValue(args.search_type || 'and', 'search_type', SEARCH_TYPES)
  let body = ''
  if (clauses.length === 1) body = clauses[0]
  else if (clauses.length > 1) body = mode === 'or' ? `(${clauses.join(' OR ')})` : clauses.join(' AND ')
  if (from || to) {
    const range = `submissions.submission_status_date:[${from || '19000101'} TO ${to || '30000101'}]`
    body = body ? `${body} AND ${range}` : range
  }
  return body
}

async function fdaGet(deps, exec, params) {
  const readEnv = deps.resolveEnv || resolveEnv
  const key = await readEnv('OPENFDA_API_KEY')
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value != null && value !== '') query.set(name, String(value))
  }
  if (key) query.set('api_key', key)
  const url = `${API}?${query}`
  const result = await pace(deps, Boolean(key)).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) {
      return { url: publicUrl(url), total: 0, results: [], last_updated: null, empty: true }
    }
    if (result.status === 400) remote({ error: `openFDA rejected the query${result.detail ? `: ${result.detail}` : ''}` })
    const hint = result.status === 429 ? ' (rate limited; set OPENFDA_API_KEY for a larger quota)' : ''
    remote({ error: `openFDA API error ${result.status || ''}${hint}${result.detail ? `: ${result.detail}` : ''}`.trim() })
  }
  const rows = Array.isArray(result.data?.results) ? result.data.results : []
  return {
    url: publicUrl(url),
    total: result.data?.meta?.results?.total ?? null,
    last_updated: result.data?.meta?.last_updated || null,
    results: rows,
    empty: false,
  }
}

function stamp(extra) {
  return {
    source: 'drugsfda',
    dataset: 'Drugs@FDA',
    license: 'CC0',
    not_advice: NOT_ADVICE,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

async function searchApplications(args, exec, deps) {
  const search = searchExpression(args)
  const maxRecords = capInt(args.max_records, 'max_records', 10, MAX_RECORDS)
  const page = await fdaGet(deps, exec, { search, limit: maxRecords })
  const records = page.results.map(applicationRecord)
  const total = page.total ?? records.length
  return stamp({
    action: 'search',
    search,
    total,
    n_returned: records.length,
    truncated: total > records.length,
    last_updated: page.last_updated,
    harmonized_note: 'generic and pharm_class filters only see applications that carry an openFDA harmonized block. A total from those filters is a lower bound.',
    records,
    source_url: page.url,
  })
}

async function oneApplication(args, exec, deps) {
  const number = phrase(args.application_number, 'application_number')
  if (!number || !APP_NUMBER.test(number)) bad('application_number must look like NDA020702, ANDA076543, or BLA125514')
  const page = await fdaGet(deps, exec, { search: quote('application_number', number), limit: 1 })
  const raw = page.results.find((row) => row.application_number === number) || null
  return stamp({
    action: 'application',
    application_number: number,
    found: Boolean(raw),
    last_updated: page.last_updated,
    record: raw ? applicationRecord(raw) : null,
    source_url: page.url,
  })
}

async function countApplications(args, exec, deps) {
  const requested = phrase(args.count_field, 'count_field')
  if (!requested) bad('count_field is required')
  const apiField = COUNT_FIELDS[requested] || (requested.includes('.') ? requested : null)
  if (!apiField) bad(`count_field must be one of ${Object.keys(COUNT_FIELDS).join(', ')}, or an openFDA field path`)
  const mode = enumValue(args.search_type || 'and', 'search_type', SEARCH_TYPES)
  const clauses = filtersOf(args)
  let search = ''
  if (clauses.length === 1) search = clauses[0]
  else if (clauses.length > 1) search = mode === 'or' ? `(${clauses.join(' OR ')})` : clauses.join(' AND ')
  const maxBuckets = capInt(args.max_buckets, 'max_buckets', 25, MAX_BUCKETS)
  const page = await fdaGet(deps, exec, { count: apiField, limit: maxBuckets, ...(search ? { search } : {}) })
  const buckets = page.results.map((row) => ({ term: row.term ?? null, count: row.count ?? null }))
  return stamp({
    action: 'count',
    count_field: requested,
    api_field: apiField,
    search: search || null,
    n_buckets: buckets.length,
    may_be_truncated: buckets.length >= maxBuckets,
    bucket_sum: buckets.reduce((sum, row) => sum + (Number(row.count) || 0), 0),
    note: page.empty ? 'openFDA returned no buckets. A field it cannot count looks the same as a real zero.' : null,
    buckets,
    source_url: page.url,
  })
}

async function listClasses(args, exec, deps) {
  const classType = enumValue(args.class_type || 'epc', 'class_type', CLASS_TYPES)
  const maxBuckets = capInt(args.max_buckets, 'max_buckets', 25, MAX_BUCKETS)
  const page = await fdaGet(deps, exec, { count: CLASS_FIELDS[classType], limit: maxBuckets })
  const classes = page.results.map((row) => ({ term: row.term ?? null, count: row.count ?? null }))
  return stamp({
    action: 'classes',
    class_type: classType,
    n_classes: classes.length,
    may_be_truncated: classes.length >= maxBuckets,
    note: 'Counts cover only applications that have a harmonized block.',
    classes,
    source_url: page.url,
  })
}

function setsFrom(records, brand) {
  const needle = brand.toUpperCase()
  const products = []
  for (const record of records) {
    for (const product of record.products || []) {
      products.push({ record, product, name: String(product.brand_name || '') })
    }
  }
  const exact = products.filter((item) => item.name.toUpperCase() === needle)
  const pool = exact.length ? exact : products.filter((item) => item.name.toUpperCase().includes(needle))
  const usedApps = new Set(pool.map((item) => item.record.application_number))
  const sets = new Map()
  const brandNames = []
  const leftOut = []
  for (const item of products) {
    if (!usedApps.has(item.record.application_number)) continue
    const key = ingredientKey(item.product)
    if (!pool.includes(item) || !key.length) {
      if (item.name) leftOut.push(item.name)
      continue
    }
    brandNames.push(item.name)
    const id = key.join('|')
    if (!sets.has(id)) {
      const sample = (item.product.active_ingredients || []).map((ingredient) => ingredient.name).filter(Boolean)
      sets.set(id, { names: key, sample })
    }
  }
  return {
    sets: [...sets.values()],
    brandNames: [...new Set(brandNames)].sort(),
    leftOut: [...new Set(leftOut)].sort(),
    reference: [...usedApps].filter(Boolean),
  }
}

function isTentative(record) {
  const products = record.products || []
  if (!products.length) return false
  const onlyTentative = products.every((product) => product.marketing_status === 'None (Tentative Approval)')
  const approved = (record.submissions || []).some((item) => item.submission_type === 'ORIG' && item.submission_status === 'AP')
  return onlyTentative && !approved
}

async function genericEquivalents(args, exec, deps) {
  const brand = phrase(args.brand, 'brand')
  if (!brand) bad('brand is required')
  const maxRecords = capInt(args.max_records, 'max_records', 20, MAX_RECORDS)
  const brandPage = await fdaGet(deps, exec, { search: quote('products.brand_name', brand), limit: maxRecords })
  const brandRecords = brandPage.results.map(applicationRecord)
  const grouped = setsFrom(brandRecords, brand)
  const equivalents = []
  const seen = new Set()
  let truncated = (brandPage.total ?? brandRecords.length) > brandRecords.length
  for (const set of grouped.sets) {
    const sample = [...set.sample].sort((a, b) => a.toUpperCase().localeCompare(b.toUpperCase()))[0]
    const page = await fdaGet(deps, exec, { search: quote('products.active_ingredients.name', sample), limit: MAX_RECORDS })
    if ((page.total ?? page.results.length) > page.results.length) truncated = true
    for (const record of page.results.map(applicationRecord)) {
      const matches = (record.products || []).some((product) => ingredientKey(product).join('|') === set.names.join('|'))
      if (!matches || seen.has(record.application_number)) continue
      seen.add(record.application_number)
      equivalents.push({ ...record, is_reference: grouped.reference.includes(record.application_number) })
    }
  }
  const shown = equivalents.slice(0, maxRecords)
  return stamp({
    action: 'equivalents',
    brand,
    brand_names: grouped.brandNames,
    brand_names_left_out: grouped.leftOut,
    reference_applications: grouped.reference.filter(Boolean),
    active_ingredient_sets: grouped.sets.map((set) => set.names),
    tentative_applications: shown.filter(isTentative).map((record) => record.application_number),
    n_returned: shown.length,
    truncated: truncated || equivalents.length > shown.length,
    note: 'Equivalence here is the same set of active-ingredient names. Strength, dosage form, and route are ignored. A biosimilar whose name adds a four-letter suffix is a different ingredient string and is not returned. Read te_code before calling two products substitutable. A tentative application with no approved original submission may not be marketed in the US.',
    last_updated: brandPage.last_updated,
    equivalents: shown,
    source_url: brandPage.url,
  })
}

async function statistics(_args, exec, deps) {
  const totalPage = await fdaGet(deps, exec, { search: '_exists_:application_number', limit: 1 })
  const status = await fdaGet(deps, exec, { count: 'products.marketing_status', limit: 10 })
  const forms = await fdaGet(deps, exec, { count: 'products.dosage_form.exact', limit: 1000 })
  const routes = await fdaGet(deps, exec, { count: 'products.route.exact', limit: 1000 })
  const sponsors = await fdaGet(deps, exec, { count: 'sponsor_name', limit: 25 })
  const buckets = (page) => page.results.map((row) => ({ term: row.term ?? null, count: row.count ?? null }))
  const formBuckets = buckets(forms)
  const routeBuckets = buckets(routes)
  return stamp({
    action: 'statistics',
    total_applications: totalPage.total,
    last_updated: totalPage.last_updated,
    marketing_status: buckets(status),
    dosage_form_top: formBuckets.slice(0, 25),
    route_top: routeBuckets.slice(0, 25),
    sponsor_top: buckets(sponsors),
    dosage_form_distinct: formBuckets.length,
    route_distinct: routeBuckets.length,
    dosage_form_may_be_truncated: formBuckets.length >= 1000,
    route_may_be_truncated: routeBuckets.length >= 1000,
    note: 'marketing_status buckets overlap: an application matches a status when any one product has it. Distinct counts stop at 1,000.',
    source_url: totalPage.url,
  })
}

export async function runDrugsFda(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') return await searchApplications(args, exec, deps)
    if (action === 'application') return await oneApplication(args, exec, deps)
    if (action === 'count') return await countApplications(args, exec, deps)
    if (action === 'classes') return await listClasses(args, exec, deps)
    if (action === 'equivalents') return await genericEquivalents(args, exec, deps)
    return await statistics(args, exec, deps)
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'application') {
    const record = value.record
    const text = value.found
      ? `${record.application_number} · ${record.sponsor_name || 'sponsor?'} · original approval ${record.original_approval || 'none'}`
      : `${value.application_number}: not in Drugs@FDA`
    return [{ type: 'text', text }]
  }
  if (value.action === 'search') {
    const lines = (value.records || []).slice(0, 8).map((record) => `${record.application_number} · ${record.sponsor_name || ''} · ${record.original_approval || 'no original approval'}`)
    return [{ type: 'text', text: [`Drugs@FDA: ${value.total} match(es), showing ${value.n_returned}`, ...lines].join('\n') }]
  }
  if (value.action === 'equivalents') {
    return [{ type: 'text', text: `${value.brand}: ${value.n_returned} application(s) with the same ingredient set${value.truncated ? ' (list truncated)' : ''}` }]
  }
  if (value.action === 'count' || value.action === 'classes') {
    const rows = value.buckets || value.classes || []
    return [{ type: 'text', text: `${value.action}: ${rows.length} bucket(s)${value.may_be_truncated ? ', and there may be more' : ''}` }]
  }
  return [{ type: 'text', text: `Drugs@FDA applications: ${value.total_applications ?? 'unknown'}` }]
}

export const name = 'academic-harness-drugsfda'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'drugsfda',
    description: [
      'Look up Drugs@FDA applications through openFDA: NDA, ANDA, and BLA records, products, marketing status, and submission history.',
      'action=search filters by brand, generic, active_ingredient, sponsor, marketing_status, dosage_form, route, pharm_class, or a submission date. generic and pharm_class only match applications that have a harmonized block.',
      'action=application reads one number such as NDA020702 or BLA125514. The original approval is the ORIG submission with status AP. Only AP is an approval.',
      'action=count buckets one field (sponsor_name, marketing_status, dosage_form, route, te_code, or a pharm_class_* field). action=classes lists pharmacologic class names.',
      'action=equivalents finds applications whose product has the same set of active-ingredient names as a brand. Strength and form are ignored, and a biosimilar suffix will not match. Read te_code before treating products as substitutable.',
      'action=statistics returns dataset-wide totals. A Discontinued product can still have been approved. Tentative approval is not a US marketing approval.',
      'Cite openFDA and Drugs@FDA, the application number, and last_updated. Labels are openfda endpoint drug/label. Trials are clinicaltrials. This is not medical advice.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'search, application, count, classes, equivalents, or statistics.' },
      application_number: { type: 'string', description: 'application: NDA, ANDA, or BLA plus six digits.' },
      brand: { type: 'string', description: 'Product brand phrase, such as ZEMPLAR. equivalents requires this.' },
      generic: { type: 'string', description: 'Harmonized generic name. Misses applications with no openFDA block.' },
      active_ingredient: { type: 'string', description: 'Active ingredient phrase, such as PARICALCITOL. Also matches that string inside a longer name.' },
      sponsor: { type: 'string', description: 'Sponsor phrase. One company often has several stored names.' },
      marketing_status: { type: 'string', enum: MARKETING, description: 'Prescription, Over-the-counter, Discontinued, or None (Tentative Approval).' },
      dosage_form: { type: 'string', description: 'Dosage form phrase, such as TABLET.' },
      route: { type: 'string', description: 'Route phrase, such as ORAL.' },
      pharm_class: { type: 'string', description: 'Class name as action=classes lists it, including the bracketed suffix.' },
      pharm_class_type: { type: 'string', enum: CLASS_TYPES, description: 'epc (default), moa, cs, or pe. Used with pharm_class.' },
      class_type: { type: 'string', enum: CLASS_TYPES, description: 'classes: which class list to count. Default epc.' },
      search_type: { type: 'string', enum: SEARCH_TYPES, description: 'and (default) or or. A date bound still applies to every match.' },
      submission_date_from: { type: 'string', description: 'search: inclusive lower bound on any submission status date, YYYY-MM-DD.' },
      submission_date_to: { type: 'string', description: 'search: inclusive upper bound on any submission status date.' },
      raw_search: { type: 'string', description: 'search: an openFDA search string used instead of the filters.' },
      count_field: { type: 'string', description: 'count: sponsor_name, application_number, dosage_form, route, marketing_status, te_code, or pharm_class_epc, pharm_class_moa, pharm_class_cs, pharm_class_pe.' },
      max_records: { type: 'number', description: 'search and equivalents: records to return, at most 100. The total is still reported.' },
      max_buckets: { type: 'number', description: 'count and classes: buckets to return, at most 1000.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runDrugsFda(args, exec)
    },
    presentCall(args) {
      const subject = args.application_number || args.brand || args.active_ingredient || args.generic || args.count_field || ''
      return { card: 'generic', title: `Drugs@FDA ${args.action || ''}: ${subject}`.trim(), kind: 'search' }
    },
  }))
}
