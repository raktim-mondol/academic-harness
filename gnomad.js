/**
 * gnomAD: allele counts and gene constraint on GRCh38.
 *
 * Keyless GraphQL at gnomad.broadinstitute.org/api. A count is the number of
 * alleles in that dataset. It is not a clinical classification and not an
 * ancestry-specific frequency unless the dataset name says so.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://gnomad.broadinstitute.org/api'
const ACTIONS = ['variant', 'search', 'gene', 'constraint']
const DATASETS = ['gnomad_r4', 'gnomad_r4_non_ukb', 'gnomad_r3', 'gnomad_r2_1']
const NOT_CLINICAL = 'An allele count or frequency is not a clinical classification. It counts alleles in the named dataset, not patients in a clinic, and it is not ancestry-specific unless the dataset name says so.'

const VARIANT_QUERY = `query Variant($variantId: String!, $dataset: DatasetId!) {
  variant(variantId: $variantId, dataset: $dataset) {
    variant_id chrom pos ref alt rsids
    exome { ac an af }
    genome { ac an af }
  }
}`
const SEARCH_QUERY = `query VariantSearch($query: String!, $dataset: DatasetId!) {
  variant_search(query: $query, dataset: $dataset) { variant_id }
}`
const GENE_QUERY = `query GeneVariants($symbol: String, $dataset: DatasetId!) {
  gene(gene_symbol: $symbol, reference_genome: GRCh38) {
    gene_id symbol chrom start stop
    variants(dataset: $dataset) { variant_id pos ref alt rsids exome { ac an af } genome { ac an af } }
  }
}`
const CONSTRAINT_QUERY = `query GeneConstraint($symbol: String) {
  gene(gene_symbol: $symbol, reference_genome: GRCh38) {
    gene_id symbol chrom start stop
    gnomad_constraint {
      exp_lof obs_lof oe_lof oe_lof_lower oe_lof_upper
      exp_mis obs_mis oe_mis
      pli
    }
  }
}`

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

function pace(deps) {
  const test = Boolean(deps?.fetchJson)
  return getLimiter(test ? 'gnomad:test' : 'gnomad', { minIntervalMs: test ? 0 : 300 })
}

function datasetOf(value) {
  const text = String(value || 'gnomad_r4').trim()
  if (!DATASETS.includes(text)) bad(`dataset must be one of ${DATASETS.join(', ')}`)
  return text
}

function counts(block) {
  if (!block) return null
  return { ac: block.ac ?? null, an: block.an ?? null, af: block.af ?? null }
}

function variantRow(row) {
  const exome = counts(row.exome)
  const genome = counts(row.genome)
  const af = [exome?.af, genome?.af].filter((value) => typeof value === 'number')
  return {
    variant_id: row.variant_id || null,
    chrom: row.chrom || null,
    pos: row.pos ?? null,
    ref: row.ref || null,
    alt: row.alt || null,
    rsids: row.rsids || [],
    exome,
    genome,
    max_af: af.length ? Math.max(...af) : null,
  }
}

async function graphql(deps, exec, query, variables) {
  const result = await pace(deps).run(() => client(deps)(API, {
    method: 'POST',
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': searchUserAgent() },
    body: JSON.stringify({ query, variables }),
  }))
  if (!result.ok) remote({ error: `gnomAD API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  if (result.data?.errors?.length) remote({ error: `gnomAD GraphQL error: ${result.data.errors.map((item) => item.message).join('; ').slice(0, 300)}` })
  return result.data?.data || {}
}

function stamp(extra) {
  return {
    source: 'gnomad',
    reference_genome: 'GRCh38',
    not_clinical: NOT_CLINICAL,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

export async function runGnomad(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'variant').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const dataset = datasetOf(args.dataset)
    if (action === 'search') {
      const query = String(args.query || '').trim()
      if (!query) bad('query is required, such as rs7903146')
      const data = await graphql(deps, exec, SEARCH_QUERY, { query, dataset })
      const ids = (data.variant_search || []).map((row) => row.variant_id).filter(Boolean)
      return stamp({ action, dataset, query, count: ids.length, variant_ids: ids.slice(0, 10), truncated: ids.length > 10 })
    }
    if (action === 'gene') {
      const symbol = String(args.symbol || '').trim()
      if (!symbol) bad('symbol is required')
      const maxRecords = Number(args.max_records) || 15
      if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 40) bad('max_records must be from 1 to 40')
      const data = await graphql(deps, exec, GENE_QUERY, { symbol, dataset })
      const gene = data.gene
      const rows = (gene?.variants || []).map(variantRow).sort((a, b) => (b.max_af || 0) - (a.max_af || 0))
      return stamp({
        action, dataset, found: Boolean(gene),
        gene: gene ? { gene_id: gene.gene_id, symbol: gene.symbol, chrom: gene.chrom, start: gene.start, stop: gene.stop } : null,
        count: rows.length,
        truncated: rows.length > maxRecords,
        variants: rows.slice(0, maxRecords),
        note: 'The variant list is the variants gnomAD returned for this gene, capped here by allele frequency. A missing variant is not a frequency of zero.',
      })
    }
    if (action === 'constraint') {
      const symbol = String(args.symbol || '').trim()
      if (!symbol) bad('symbol is required')
      const data = await graphql(deps, exec, CONSTRAINT_QUERY, { symbol })
      const gene = data.gene
      return stamp({
        action, found: Boolean(gene?.gnomad_constraint),
        gene: gene ? { gene_id: gene.gene_id, symbol: gene.symbol, chrom: gene.chrom, start: gene.start, stop: gene.stop } : null,
        constraint: gene?.gnomad_constraint || null,
        note: 'Constraint compares observed and expected variation. pLI and the loss-of-function ratio are not a clinical classification.',
      })
    }
    const variantId = String(args.variant_id || '').trim()
    if (!/^\d+-[\d]+-[ACGT]+-[ACGT]+$/i.test(variantId) && !/^M-\d+-[ACGT]+-[ACGT]+$/i.test(variantId)) {
      bad('variant_id must look like 10-112998590-C-T. Use action search to resolve an rsID.')
    }
    const data = await graphql(deps, exec, VARIANT_QUERY, { variantId, dataset })
    return stamp({
      action, dataset, variant_id: variantId,
      found: Boolean(data.variant),
      record: data.variant ? variantRow(data.variant) : null,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'variant') {
    const af = value.record?.exome?.af ?? value.record?.genome?.af
    return [{ type: 'text', text: value.found ? `${value.variant_id}: af ${af ?? 'not counted'} in ${value.dataset}. Not a clinical classification.` : `${value.variant_id}: not in ${value.dataset}` }]
  }
  if (value.action === 'constraint') return [{ type: 'text', text: value.found ? `${value.gene?.symbol}: pLI ${value.constraint?.pli ?? 'not recorded'}` : 'No constraint record' }]
  return [{ type: 'text', text: `gnomAD ${value.action}: ${value.count ?? 0}` }]
}

export const name = 'academic-harness-gnomad'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'gnomad',
    description: [
      'Look up gnomAD allele counts and gene constraint on GRCh38. dataset defaults to gnomad_r4.',
      'action=variant reads one id such as 10-112998590-C-T and returns exome and genome ac, an, and af. action=search resolves an rsID to variant ids. action=gene lists the highest-frequency variants for a symbol. action=constraint reads loss-of-function and missense constraint, including pLI.',
      'A count is not a clinical classification and not an ancestry-specific frequency unless the dataset name says so. A missing variant is not a frequency of zero. ClinGen classifications are clingen.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'variant (default), search, gene, or constraint.' },
      variant_id: { type: 'string', description: 'variant: chrom-pos-ref-alt, such as 10-112998590-C-T.' },
      query: { type: 'string', description: 'search: an rsID or other gnomAD query.' },
      symbol: { type: 'string', description: 'gene or constraint: a gene symbol, such as TP53.' },
      dataset: { type: 'string', enum: DATASETS, description: 'gnomad_r4 (default), gnomad_r4_non_ukb, gnomad_r3, or gnomad_r2_1.' },
      max_records: { type: 'number', description: 'gene: how many variants to return, at most 40. The highest frequencies are kept.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runGnomad(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `gnomAD ${args.action || 'variant'}: ${args.variant_id || args.symbol || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
