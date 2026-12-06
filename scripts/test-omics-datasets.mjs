/**
 * GEO, ArrayExpress, PRIDE, MetaboLights, and MGnify. No network.
 */
import assert from 'node:assert/strict'
import { runGeo } from '../geo.js'
import { runArrayexpress } from '../arrayexpress.js'
import { runPride } from '../pride.js'
import { runMetabolights } from '../metabolights.js'
import { runMgnify } from '../mgnify.js'
import { suggestByKeywords } from '../literature-search.js'

function ok(data, headers) {
  return { ok: true, status: 200, data, headers }
}

{
  const urls = []
  const data = await runGeo({ action: 'search', term: 'gse[ETYP] AND pancreas', max_records: 5 }, { signal: null }, {
    fetchJson: async (url) => {
      urls.push(url)
      if (url.includes('esearch')) return ok({ esearchresult: { count: '2', idlist: ['1'], querytranslation: 'pancreas[All Fields]', warninglist: { quotedphrasesnotfound: ['No items found.'] } } })
      return ok({ result: { uids: ['1'], 1: { accession: 'GSE1', title: 'Islets', n_samples: '3', ftplink: 'ftp://ftp.ncbi.nlm.nih.gov/geo/series/GSE1nnn/GSE1/', taxon: 'Homo sapiens', samples: [{ accession: 'GSM2', title: 'b' }, { accession: 'GSM1', title: 'a' }] } } })
    },
  })
  assert.match(urls[0], /db=gds/)
  assert.match(urls[0], /retmax=5/)
  assert.equal(data.records[0].accession, 'GSE1')
  assert.match(data.records[0].ftplink, /^https:\/\/ftp\.ncbi\.nlm\.nih\.gov\//)
  assert.equal(data.records[0].samples[0].accession, 'GSM1')
  assert.equal(data.record_kind, 'dataset')
  assert.equal(Object.keys(data.search_warnings).length, 0)
  assert.match(data.note, /not a paper/)
}

{
  let called = false
  const data = await runGeo({ action: 'series', accession: 'GSM1' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /GSE/)
  assert.equal(called, false)
}

{
  const urls = []
  const data = await runGeo({ action: 'series', accession: 'GSE84133' }, { signal: null }, {
    fetchJson: async (url) => {
      urls.push(url)
      if (url.includes('esearch')) return ok({ esearchresult: { count: '1', idlist: ['9'] } })
      return ok({ result: { uids: ['9'], 9: { accession: 'GSE84133', n_samples: 2, ftplink: 'ftp://ftp.ncbi.nlm.nih.gov/geo/series/GSE84nnn/GSE84133/', taxon: 'Homo sapiens' } } })
    },
    fetchText: async (url) => {
      urls.push(url)
      assert.match(url, /targ=self/)
      return ok('^SERIES = GSE84133\n!Series_title = pancreas\n!Series_geo_accession = GSE84133\n!Series_sample_id = GSM1\n!Series_relation = SuperSeries of: GSE2\n!Series_supplementary_file = ftp://ftp.ncbi.nlm.nih.gov/geo/series/GSE84nnn/GSE84133/suppl/file.txt\n')
    },
  })
  assert.equal(data.records[0].title, 'pancreas')
  assert.equal(data.records[0].n_sample_ids, 1)
  assert.equal(data.records[0].samples.length, 0)
  assert.match(data.records[0].supplementary_files.series[0], /^https:\/\//)
  assert.match(data.superseries_note, /SuperSeries/)
  assert.equal(urls.some((url) => url.includes('targ=gsm')), false)
}

{
  const data = await runArrayexpress({ action: 'search', organism: 'Homo sapiens', query: 'pancreas' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /facet\.organism=homo\+sapiens/)
      assert.match(url, /pageSize=10/)
      return ok({ totalHits: 40, isTotalHitsExact: true, hits: [{ accession: 'E-MTAB-1', title: 'Islets', isPublic: true, release_date: '2020-01-01' }] })
    },
  })
  assert.equal(data.records[0].accession, 'E-MTAB-1')
  assert.equal(data.truncated, true)
  assert.equal(data.record_kind, 'dataset')
}

{
  const data = await runArrayexpress({ action: 'experiment', accession: 'E-MTAB-9' }, { signal: null }, {
    fetchJson: async () => ok({
      accno: 'E-MTAB-9',
      attributes: [{ name: 'ReleaseDate', value: '2020-01-02' }],
      section: {
        type: 'Study',
        attributes: [
          { name: 'Title', value: 'Islets' },
          { name: 'Organism', value: 'Homo sapiens' },
          { name: 'Description', value: 'A study' },
        ],
        subsections: [
          { type: 'Samples', attributes: [{ name: 'Sample count', value: '4' }, { name: 'Experimental Factors', value: 'disease' }] },
          { type: 'Author', attributes: [{ name: 'Name', value: 'A Person' }] },
        ],
      },
    }),
  })
  assert.equal(data.record.title, 'Islets')
  assert.equal(data.record.release_date, '2020-01-02')
  assert.equal(data.record.sample_count, 4)
  assert.deepEqual(data.record.organisms, ['Homo sapiens'])
  assert.equal(data.record.authors[0].name, 'A Person')
  assert.deepEqual(data.record.experimental_factors, ['disease'])
}

{
  const data = await runArrayexpress({ action: 'samples', accession: 'E-MTAB-1' }, { signal: null }, {
    fetchJson: async () => ok({ accno: 'E-MTAB-1', section: { type: 'Study', files: [] } }),
    fetchText: async () => { throw new Error('must not fetch a sheet') },
  })
  assert.equal(data.error, 'no_sdrf')
}

{
  const data = await runArrayexpress({ action: 'samples', accession: 'E-MTAB-1', max_records: 1 }, { signal: null }, {
    fetchJson: async () => ok({
      accno: 'E-MTAB-1',
      section: { files: [{ path: 'E-MTAB-1.sdrf.txt', size: 20, attributes: [{ name: 'Type', value: 'SDRF File' }] }] },
    }),
    fetchText: async (url) => {
      assert.match(url, /\/files\/E-MTAB-1\/E-MTAB-1\.sdrf\.txt$/)
      return ok('Source Name\tFactor Value\ncell-a\tcase\ncell-a\tcase\n')
    },
  })
  assert.equal(data.n_samples, 1)
  assert.equal(data.n_rows, 2)
  assert.equal(data.rows_truncated, true)
  assert.match(data.note, /not a donor/)
}

{
  const data = await runPride({ action: 'search', disease: 'Covid-19', keyword: 'plasma' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(decodeURIComponent(url), /diseases==Covid-19/)
      assert.match(url, /pageSize=10/)
      return ok([{ accession: 'PXD1', title: 'Plasma', organisms: [{ name: 'Homo sapiens' }], references: [{ pubmedID: 12, doi: 'https://doi.org/10.1/ABC' }] }], { get: (name) => (name === 'total_records' ? '80' : null) })
    },
  })
  assert.equal(data.api_total, 80)
  assert.equal(data.records[0].organisms[0], 'Homo sapiens')
  assert.equal(data.records[0].references[0].doi, '10.1/abc')
  assert.equal(data.records_truncated, true)
  assert.match(data.note, /not a paper/)
}

{
  let called = false
  const data = await runPride({ action: 'protein', protein_accession: 'P04637-1' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok([]) },
  })
  assert.match(data.error, /isoform/)
  assert.equal(called, false)
}

{
  const data = await runPride({ action: 'protein', protein_accession: 'P04637' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /proteins\/search\?accession=P04637/)
      return ok([{ proteinAccession: 'P04637', projects: ['PXD2', 'PXD1'] }])
    },
  })
  assert.deepEqual(data.records[0].projects, ['PXD1', 'PXD2'])
  assert.match(data.index_note, /does not cover|absent/)
}

{
  const data = await runPride({ action: 'project', accession: 'PXD9' }, { signal: null }, {
    fetchJson: async () => ({ ok: false, status: 404, data: null }),
  })
  assert.deepEqual(data.not_found, ['PXD9'])
}

{
  const data = await runMetabolights({ action: 'list', max_records: 2 }, { signal: null }, {
    fetchJson: async () => ok({ studies: 3, content: ['MTBLS10', 'MTBLS2', 'MTBLS1'] }),
  })
  assert.deepEqual(data.accessions, ['MTBLS1', 'MTBLS2'])
  assert.equal(data.count, 3)
  assert.equal(data.truncated, true)
  assert.match(data.list_note, /no keyword|accessions only|action=study/)
}

{
  const data = await runMetabolights({ action: 'study', accession: 'mtbls1', include_samples: true, max_records: 1 }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /\/public\/study\/MTBLS1$/)
      return ok({ content: { studyIdentifier: 'MTBLS1', title: 'Serum', sampleTable: { fields: { a: { index: 0, header: 'Sample' } }, data: [['s1'], ['s2']] }, assays: [{ technology: 'NMR' }] } })
    },
  })
  assert.equal(data.records[0].title, 'Serum')
  assert.equal(data.records[0].sample_table.n_rows_total, 2)
  assert.equal(data.records[0].sample_table.rows_truncated, true)
  assert.equal(data.record_kind, 'dataset')
}

{
  const data = await runMetabolights({ action: 'files', accession: 'MTBLS1', pattern: '*.mzML' }, { signal: null }, {
    fetchJson: async (url) => {
      if (url.includes('/files?')) return ok({ study: [{ file: 'i_Investigation.txt', type: 'metadata', directory: false }] })
      assert.match(url, /search_pattern=\*\.mzML/)
      return ok({ files: [{ name: 'FILES/run.mzML' }] })
    },
  })
  assert.equal(data.n_data_files, 1)
  assert.deepEqual(data.metadata_files, ['i_Investigation.txt'])
}

{
  let called = false
  const data = await runMgnify({ action: 'search', query: 'gut', biome_lineage: 'root:Host-associated' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /exactly one/)
  assert.equal(called, false)
}

{
  const data = await runMgnify({ action: 'search', biome_lineage: 'root:Host-associated:Human:Digestive system' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /\/biomes\/root:Host-associated:Human:Digestive%20system\/studies/)
      return ok({ meta: { pagination: { count: 2 } }, data: [{ id: 'MGYS00000002', attributes: { 'study-name': 'Gut', 'samples-count': 4 }, relationships: { biomes: { data: [{ id: 'root:Host-associated' }] } } }] })
    },
  })
  assert.equal(data.records[0].study_name, 'Gut')
  assert.equal(data.count, 2)
  assert.equal(data.truncated, true)
  assert.match(data.note, /not a paper/)
}

{
  const data = await runMgnify({ action: 'analyses', accession: 'MGYS00002008' }, { signal: null }, {
    fetchJson: async () => ok({ meta: { pagination: { count: 1 } }, data: [{ id: 'MGYA1', attributes: { 'pipeline-version': 5, 'experiment-type': 'amplicon' }, relationships: { run: { data: { id: 'ERR1' } } } }] }),
  })
  assert.equal(data.analyses[0].pipeline_version, '5')
  assert.equal(data.analyses[0].run_accession, 'ERR1')
  assert.equal(data.truncated, false)
}

const geo = suggestByKeywords('deposited omics dataset of pancreas RNA-seq')
assert.deepEqual(geo.map((item) => item.tool), ['geo'])
const pride = suggestByKeywords('PRIDE proteomics dataset for TP53')
assert.ok(pride.some((item) => item.tool === 'pride'))
assert.equal(pride.some((item) => item.tool === 'geo'), false)

console.log('omics datasets ok')
