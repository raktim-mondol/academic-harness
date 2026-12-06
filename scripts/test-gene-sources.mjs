/**
 * Gene and protein lookup tools. No network.
 */
import assert from 'node:assert/strict'
import { runEnsembl } from '../ensembl.js'
import { runProteinAtlas } from '../proteinatlas.js'
import { runInterPro } from '../interpro.js'
import { runOls } from '../ols.js'
import { runQuickGo } from '../quickgo.js'
import { runAntibodyRegistry } from '../antibodyregistry.js'

function ok(data) {
  return { ok: true, status: 200, data }
}

{
  let url = ''
  const data = await runEnsembl({ action: 'lookup', symbol: 'TP53', species: 'human' }, { signal: null }, {
    fetchJson: async (requested) => {
      url = requested
      return ok({ id: 'ENSG00000141510', display_name: 'TP53', biotype: 'protein_coding', species: 'homo_sapiens', seq_region_name: '17', start: 7661779, end: 7687546, strand: -1, assembly_name: 'GRCh38' })
    },
  })
  assert.match(url, /\/lookup\/symbol\/homo_sapiens\/TP53$/)
  assert.equal(data.record.id, 'ENSG00000141510')
  assert.equal(data.record.seq_region, '17')
}

{
  let called = false
  const data = await runEnsembl({ action: 'overlap', region: 'not-a-region' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok([]) },
  })
  assert.match(data.error, /region must look like/)
  assert.equal(called, false)
}

{
  const data = await runEnsembl({ action: 'xrefs', id: 'ENSG00000141510', max_records: 1 }, { signal: null }, {
    fetchJson: async () => ok([
      { dbname: 'HGNC', primary_id: '11998', display_id: 'TP53', description: 'HGNC' },
      { dbname: 'EntrezGene', primary_id: '7157', display_id: '7157', description: 'NCBI' },
    ]),
  })
  assert.equal(data.count, 2)
  assert.equal(data.truncated, true)
  assert.equal(data.db_counts.HGNC, 1)
  assert.equal(data.records[0].primary_id, '11998')
}

{
  const data = await runEnsembl({ action: 'homology', symbol: 'TP53', target_species: 'mouse' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /target_species=mus_musculus/)
      return ok({ data: [{ id: 'ENSG00000141510', homologies: [{ type: 'ortholog_one2one', species: 'mus_musculus', id: 'ENSMUSG00000059552', protein_id: 'ENSMUSP00000104298' }] }] })
    },
  })
  assert.equal(data.records[0].gene_id, 'ENSMUSG00000059552')
}

{
  const data = await runEnsembl({ action: 'vep', variant_id: 'rs1042522' }, { signal: null }, {
    fetchJson: async () => ok([{ most_severe_consequence: 'missense_variant', transcript_consequences: [{ transcript_id: 'ENST1', gene_symbol: 'TP53', impact: 'MODERATE', consequence_terms: ['missense_variant'] }] }]),
  })
  assert.equal(data.most_severe_consequence, 'missense_variant')
  assert.match(data.note, /not a clinical classification/)
}

{
  const data = await runProteinAtlas({ action: 'search', query: 'TP53' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /search=TP53/)
      return ok([{ Gene: 'TP53', Ensembl: 'ENSG00000141510', Uniprot: ['P04637'], 'Gene synonym': ['p53'] }])
    },
  })
  assert.equal(data.records[0].ensembl_id, 'ENSG00000141510')
  assert.equal(data.license, 'CC BY-SA 4.0')
}

{
  const data = await runProteinAtlas({ action: 'gene', ensembl_id: 'ENSG00000141510' }, { signal: null }, {
    fetchJson: async () => ok({
      Gene: 'TP53',
      Ensembl: 'ENSG00000141510',
      Uniprot: ['P04637'],
      'RNA tissue specificity': 'Low tissue specificity',
      'RNA tissue specific nTPM': { brain: 1, liver: 9, kidney: 4 },
      'Subcellular main location': ['Nucleoplasm'],
      'Antibody RRID': { CAB: 'AB_1' },
    }),
  })
  assert.equal(data.record.rna_tissue_specific_ntpm.liver, 9)
  assert.deepEqual(data.record.subcellular_main_location, ['Nucleoplasm'])
}

{
  let called = false
  const data = await runProteinAtlas({ action: 'gene', ensembl_id: 'TP53' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /ENSG/)
  assert.equal(called, false)
}

{
  const data = await runInterPro({ action: 'protein', accession: 'P04637', max_records: 5 }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /protein\/uniprot\/P04637/)
      return ok({
        count: 2,
        next: 'more',
        results: [{
          metadata: { accession: 'IPR002117', name: 'p53 family', type: 'family', source_database: 'interpro' },
          proteins: [{ protein_length: 393, entry_protein_locations: [{ fragments: [{ start: 3, end: 369 }] }] }],
        }],
      })
    },
  })
  assert.equal(data.truncated, true)
  assert.deepEqual(data.records[0].locations, [{ start: 3, end: 369 }])
}

{
  const data = await runOls({ action: 'search', query: 'melanoma', ontology: 'mondo' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /ontology=mondo/)
      return ok({ response: { numFound: 1, docs: [{ label: 'melanoma', obo_id: 'MONDO:0005105', short_form: 'MONDO_0005105', ontology_name: 'mondo' }] } })
    },
  })
  assert.equal(data.hits[0].short_form, 'MONDO_0005105')
  assert.match(data.note, /underscore/)
}

{
  let url = ''
  const data = await runOls({ action: 'term', ontology: 'mondo', obo_id: 'MONDO_0005105' }, { signal: null }, {
    fetchJson: async (requested) => {
      url = requested
      return ok({ _embedded: { terms: [{ label: 'melanoma', obo_id: 'MONDO:0005105' }] } })
    },
  })
  assert.match(decodeURIComponent(url), /obo_id=MONDO:0005105/)
  assert.equal(data.found, true)
}

{
  const urls = []
  const data = await runQuickGo({ accession: 'p04637', aspect: 'P', max_records: 1 }, { signal: null }, {
    fetchJson: async (url) => {
      urls.push(url)
      if (url.includes('/annotation/')) {
        return ok({ numberOfHits: 4, results: [{ goId: 'GO:0008285', goAspect: 'biological_process', goEvidence: 'ISS', qualifier: 'acts_upstream_of', symbol: 'TP53' }] })
      }
      return ok({ results: [{ id: 'GO:0008285', name: 'negative regulation of cell population proliferation' }] })
    },
  })
  assert.match(urls[0], /geneProductId=UniProtKB%3AP04637/)
  assert.match(urls[0], /aspect=biological_process/)
  assert.equal(data.count, 4)
  assert.equal(data.truncated, true)
  assert.equal(data.records[0].go_name, 'negative regulation of cell population proliferation')
}

{
  let called = false
  const data = await runQuickGo({ accession: 'TP53' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /UniProt accession/)
  assert.equal(called, false)
}

{
  const data = await runAntibodyRegistry({ action: 'get', ab_id: 'RRID:AB_123' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /\/antibodies\/AB_123$/)
      return ok({ abId: 'AB_123', abName: 'anti-p53', abTarget: 'TP53', catalogNum: 'DO-1', vendorName: 'Lab' })
    },
  })
  assert.equal(data.record.rrid, 'RRID:AB_123')
  assert.match(data.note, /catalog antibody/)
}

{
  const data = await runAntibodyRegistry({ action: 'search', query: 'TP53', page: 0 }, { signal: null }, {
    fetchJson: async () => { throw new Error('must not fetch') },
  })
  assert.match(data.error, /page must be a positive integer/)
}

console.log('gene sources ok')
