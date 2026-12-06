import assert from 'node:assert/strict'
import { apply as applyCell, runCellguide } from '../cellguide.js'
import { apply as applyGtex, runGtex } from '../gtex.js'
import { suggestByKeywords } from '../literature-search.js'
import { resetLimitersForTests } from '../search-http.js'

const CELLS = {
  'CL:0000622': { id: 'CL:0000622', name: 'acinar cell', synonyms: ['pancreatic acinar cell'], clDescription: 'An exocrine cell.' },
  'CL:0000542': { id: 'CL:0000542', name: 'lymphocyte', synonyms: ['lymphoid cell'], clDescription: 'A leukocyte.' },
}
const TISSUES = { 'UBERON:0000970': { id: 'UBERON:0000970', name: 'pleura', uberonDescription: 'Serous membrane.' } }
const MAPPING = { 'CL:0000622': ['UBERON:0000970', 'UBERON:0000000'] }

function cellFetchJson(url) {
  if (url.endsWith('/celltype_metadata.json')) return Promise.resolve({ ok: true, status: 200, data: CELLS })
  if (url.endsWith('/tissue_metadata.json')) return Promise.resolve({ ok: true, status: 200, data: TISSUES })
  if (url.includes('celltype_to_tissue_mapping.json')) return Promise.resolve({ ok: true, status: 200, data: MAPPING })
  if (url.includes('/computational_marker_genes/CL_0000622.json')) {
    return Promise.resolve({ ok: true, status: 200, data: [
      { symbol: 'Pnliprp1', name: 'mouse lipase', marker_score: 2.7, me: 4.6, pc: 0.91, groupby_dims: { organism_ontology_term_label: 'Mus musculus', tissue_ontology_term_label: '' } },
      { symbol: 'PRSS1', name: 'serine protease 1', marker_score: 1.2, me: 3, pc: 0.5, groupby_dims: { organism_ontology_term_label: 'Homo sapiens', tissue_ontology_term_label: 'All Tissues' } },
    ] })
  }
  if (url.includes('/canonical_marker_genes/')) return Promise.resolve({ ok: true, status: 200, data: [{ symbol: 'AMY2A', name: 'amylase', publication: '10.1/x' }] })
  if (url.includes('/validated_descriptions/CL_0000622.json')) return Promise.resolve({ ok: true, status: 200, data: { description: 'Validated acinar text.', references: ['https://doi.org/10.1/x'] } })
  if (url.includes('/gpt_descriptions/')) return Promise.resolve({ ok: true, status: 200, data: { description: 'Generated text that must stay labeled.' } })
  if (url.includes('/source_collections/CL_0000622.json')) {
    return Promise.resolve({ ok: true, status: 200, data: [{ collection_name: 'Pancreas', collection_url: 'https://cellxgene.cziscience.com/collections/1', publication_title: 'A paper', publication_url: 'https://doi.org/10.1/y', tissue: 'pancreas', disease: 'normal', organism: 'Homo sapiens' }] })
  }
  if (url.includes('/validated_descriptions/CL_0000542.json')) return Promise.resolve({ ok: false, status: 404, error: 'HTTP 404' })
  if (url.includes('_marker_genes/') || url.includes('/source_collections/')) return Promise.resolve({ ok: false, status: 404, error: 'HTTP 404' })
  return Promise.resolve({ ok: false, status: 500, error: `unexpected ${url}` })
}

function cellFetchText(url) {
  if (url.endsWith('/latest_snapshot_identifier')) return Promise.resolve({ ok: true, status: 200, data: '1793556244' })
  return Promise.resolve({ ok: false, status: 500, error: `unexpected ${url}` })
}

const cellDeps = { fetchJson: cellFetchJson, fetchText: cellFetchText }

function gtexFetch(url) {
  if (url.includes('/metadata/dataset')) {
    return Promise.resolve({ ok: true, status: 200, data: [
      { datasetId: 'gtex_v10', gencodeVersion: 'v39', genomeBuild: 'GRCh38/hg38', tissueCount: 54, subjectCount: 946, displayName: 'v10' },
      { datasetId: 'gtex_v8', gencodeVersion: 'v26', genomeBuild: 'GRCh38/hg38', tissueCount: 54, subjectCount: 948, displayName: 'v8' },
    ] })
  }
  if (url.includes('/dataset/tissueSiteDetail')) {
    return Promise.resolve({ ok: true, status: 200, data: { data: [{ tissueSiteDetailId: 'Whole_Blood', tissueSiteDetail: 'Whole Blood', ontologyId: 'UBERON:0000178', eGeneCount: 10 }, { tissueSiteDetailId: 'Liver', tissueSiteDetail: 'Liver', ontologyId: 'UBERON:0001114', eGeneCount: 20 }], paging_info: { totalNumberOfItems: 2 } } })
  }
  if (url.includes('/reference/gene')) {
    return Promise.resolve({ ok: true, status: 200, data: { data: [
      { gencodeId: 'ENSG00000130203.9', geneSymbol: 'APOE', geneSymbolUpper: 'APOE', gencodeVersion: 'v26', chromosome: 'chr19', geneType: 'protein coding', genomeBuild: 'GRCh38/hg38' },
      { gencodeId: 'ENSG00000130203.14', geneSymbol: 'APOE', geneSymbolUpper: 'APOE', gencodeVersion: 'v39', chromosome: 'chr19', geneType: 'protein coding', genomeBuild: 'GRCh38/hg38' },
    ], paging_info: { totalNumberOfItems: 2 } } })
  }
  if (url.includes('/expression/medianGeneExpression')) {
    return Promise.resolve({ ok: true, status: 200, data: { data: [
      { gencodeId: 'ENSG00000130203.9', geneSymbol: 'APOE', tissueSiteDetailId: 'Liver', median: 3181.76, unit: 'TPM' },
      { gencodeId: 'ENSG00000130203.9', geneSymbol: 'APOE', tissueSiteDetailId: 'Whole_Blood', median: 20.5, unit: 'TPM' },
    ], paging_info: { totalNumberOfItems: 2 } } })
  }
  if (url.includes('/expression/topExpressedGene')) {
    assert.equal(url.includes('filterMtGene=true'), true)
    return Promise.resolve({ ok: true, status: 200, data: { data: [{ geneSymbol: 'ALB', gencodeId: 'ENSG00000163631.16', median: 25201.3, unit: 'TPM' }], paging_info: { totalNumberOfItems: 50000 } } })
  }
  if (url.includes('/association/singleTissueEqtl')) {
    return Promise.resolve({ ok: true, status: 200, data: { data: [], paging_info: { totalNumberOfItems: 0 } } })
  }
  return Promise.resolve({ ok: false, status: 500, error: `unexpected ${url}` })
}

try {
  let cellTool
  let gtexTool
  applyCell({ tools: { register: (tool) => { cellTool = tool } } })
  applyGtex({ tools: { register: (tool) => { gtexTool = tool } } })
  assert.equal(cellTool.name, 'cellguide')
  assert.equal(gtexTool.name, 'gtex')

  const search = await runCellguide({ query: 'acinar' }, {}, cellDeps)
  assert.equal(search.snapshot_id, '1793556244')
  assert.equal(search.cell_types[0].id, 'CL:0000622')
  const info = await runCellguide({ action: 'cell', cell_type: 'acinar cell' }, {}, cellDeps)
  assert.equal(info.cell_type_id, 'CL:0000622')
  assert.equal(info.matched_from_name, true)
  assert.equal(info.description_source, 'validated')
  assert.equal(info.top_marker_genes[0].symbol, 'PRSS1')
  assert.equal(info.found_in_tissues[0], 'pleura')
  const markers = await runCellguide({ action: 'markers', cell_type: 'CL:0000622' }, {}, cellDeps)
  assert.equal(markers.marker_genes.length, 1)
  assert.equal(markers.marker_genes[0].percent_cells, 50)
  const canonical = await runCellguide({ action: 'markers', cell_type: '0000622', marker_type: 'canonical' }, {}, cellDeps)
  assert.equal(canonical.marker_genes[0].publication, '10.1/x')
  const sources = await runCellguide({ action: 'sources', id: 'CL_0000622' }, {}, cellDeps)
  assert.equal(sources.source_collections[0].organisms[0], 'Homo sapiens')
  const gpt = await runCellguide({ action: 'cell', cell_type: 'CL:0000542' }, {}, cellDeps)
  assert.equal(gpt.description_source, 'gpt')
  assert.match(gpt.description, /Generated text/)

  const datasets = await runGtex({ action: 'datasets' }, {}, { fetchJson: gtexFetch })
  assert.equal(datasets.datasets[0].dataset_id, 'gtex_v10')
  const genes = await runGtex({ action: 'genes', gene: 'APOE' }, {}, { fetchJson: gtexFetch })
  assert.deepEqual(genes.matches.APOE, ['ENSG00000130203.9'])
  assert.equal(genes.gencode_version, 'v26')
  const expression = await runGtex({ gene: 'APOE' }, {}, { fetchJson: gtexFetch })
  assert.equal(expression.tissues_ranked[0].tissue_site_detail_id, 'Liver')
  assert.equal(expression.tissues_ranked[0].median, 3181.76)
  assert.equal(expression.unit, 'TPM')
  const top = await runGtex({ action: 'top', tissue: 'Liver', n: 1 }, {}, { fetchJson: gtexFetch })
  assert.equal(top.genes[0].gene_symbol, 'ALB')
  assert.equal(top.total_genes_in_ranking, 50000)
  const eqtl = await runGtex({ action: 'eqtl', gencode_id: 'ENSG00000130203.9', tissue: 'Liver' }, {}, { fetchJson: gtexFetch })
  assert.equal(eqtl.total, 0)
  assert.match(eqtl.note, /bulk RNA-seq/)
  assert.equal((await runGtex({ action: 'top', tissue: 'not a tissue' }, {}, { fetchJson: gtexFetch })).error.includes('tissueSiteDetailId'), true)

  assert.ok(suggestByKeywords('CellGuide marker genes for CL:0000622').some((item) => item.tool === 'cellguide'))
  assert.ok(suggestByKeywords('GTEx eQTL for APOE in liver').some((item) => item.tool === 'gtex'))
  console.log('single cell ok')
} finally {
  resetLimitersForTests()
}
