/**
 * JASPAR, Rfam, UCSC, and UniBind. No network.
 */
import assert from 'node:assert/strict'
import { runJaspar } from '../jaspar.js'
import { runRfam } from '../rfam.js'
import { runUcsc } from '../ucsc.js'
import { runUnibind } from '../unibind.js'

function ok(data) {
  return { ok: true, status: 200, data }
}

{
  let url = ''
  const data = await runJaspar({ action: 'search', name: 'CTCF', tax_group: 'vertebrates' }, { signal: null }, {
    fetchJson: async (requested) => {
      url = requested
      return ok({ count: 2, next: 'more', results: [{ matrix_id: 'MA0139.2', name: 'CTCF', collection: 'CORE', base_id: 'MA0139', version: 2 }] })
    },
  })
  const decoded = decodeURIComponent(url)
  assert.match(decoded, /name=CTCF/)
  assert.match(decoded, /version=latest/)
  assert.equal(data.truncated, true)
  assert.equal(data.records[0].matrix_id, 'MA0139.2')
  assert.equal(data.license, 'CC BY 4.0')
}

{
  let called = false
  const data = await runJaspar({ action: 'matrix', matrix_id: 'MA0139' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /versioned/)
  assert.equal(called, false)
}

{
  const data = await runJaspar({ action: 'matrix', matrix_id: 'MA0139.1' }, { signal: null }, {
    fetchJson: async () => ok({
      matrix_id: 'MA0139.1', name: 'CTCF', collection: 'CORE', base_id: 'MA0139', version: 1,
      tax_group: 'vertebrates', species: [{ tax_id: 9606, name: 'Homo sapiens' }],
      class: ['C2H2 zinc finger factors'], family: ['More than 3 adjacent zinc fingers'],
      uniprot_ids: ['P49711'], pubmed_ids: ['1'],
      pfm: { A: [1, 0], C: [0, 2], G: [0, 0], T: [0, 0] },
    }),
  })
  assert.equal(data.record.consensus, 'AC')
  assert.equal(data.record.class, 'C2H2 zinc finger factors')
  assert.match(data.note, /not by itself/)
}

{
  const data = await runRfam({ family: 'RF00001' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /\/family\/RF00001$/)
      return ok({ rfam: { acc: 'RF00001', id: '5S_rRNA', description: '5S ribosomal RNA', comment: 'A comment', clan: { id: 'CL00113' }, release: '14.10' } })
    },
  })
  assert.equal(data.record.id, '5S_rRNA')
  assert.equal(data.record.clan, 'CL00113')
  assert.match(data.note, /not downloaded/)
  assert.equal(data.license, 'CC0')
}

{
  const data = await runRfam({ family: 'nope' }, { signal: null }, {
    fetchJson: async () => ({ ok: false, status: 404, data: null }),
  })
  assert.equal(data.found, false)
  assert.equal(data.error, undefined)
}

{
  let called = false
  const data = await runUcsc({ action: 'sequence', chrom: '17', start: 0, end: 5001 }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /2000/)
  assert.equal(called, false)
}

{
  const data = await runUcsc({ action: 'sequence', genome: 'hg38', chrom: 'chr17', start: 10, end: 14 }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /start=10&end=14/)
      return ok({ dna: 'acgt', chrom: 'chr17', start: 10, end: 14 })
    },
  })
  assert.equal(data.sequence, 'acgt')
  assert.match(data.coordinates, /0-based/)
}

{
  const data = await runUcsc({ action: 'tracks', filter_text: 'known' }, { signal: null }, {
    fetchJson: async () => ok({
      tracks: {
        knownGene: { shortLabel: 'GENCODE', longLabel: 'GENCODE known genes', type: 'bigGenePred' },
        other: { shortLabel: 'CpG', longLabel: 'islands', type: 'bed' },
      },
    }),
  })
  assert.equal(data.count, 1)
  assert.equal(data.tracks[0].track, 'knownGene')
}

{
  const data = await runUcsc({ action: 'track', track: 'knownGene', chrom: 'chr17', start: 1, end: 20, max_records: 1 }, { signal: null }, {
    fetchJson: async () => ok({
      itemsReturned: 4,
      maxItemsLimit: true,
      knownGene: [{ chrom: 'chr17', chromStart: 1, chromEnd: 9, name: 'ENST1', strand: '-', name2: 'TP53' }],
    }),
  })
  assert.equal(data.truncated, true)
  assert.equal(data.items[0].name, 'ENST1')
}

{
  const data = await runUnibind({ action: 'search', tf_name: 'CTCF', species: 'Homo sapiens', collection: 'Robust' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(decodeURIComponent(url), /tf_name=CTCF/)
      assert.match(url, /collection=Robust/)
      return ok({ count: 3, next: 'more', results: [{ tf_name: 'CTCF', total_peaks: '10', url: 'https://unibind.uio.no/api/v1/datasets/ENCSR.A549.CTCF/' }] })
    },
  })
  assert.equal(data.records[0].tf_id, 'ENCSR.A549.CTCF')
  assert.equal(data.truncated, true)
}

{
  const data = await runUnibind({ action: 'dataset', tf_id: 'ENCSR.A549.CTCF' }, { signal: null }, {
    fetchJson: async () => ok({
      tf_id: 'ENCSR.A549.CTCF', tf_name: 'CTCF', cell_line: ['A549'], jaspar_id: ['MA0139.1'], identifier: ['ENCSR'],
      tfbs: { DAMO: [{ jaspar_id: 'MA0139', jaspar_version: '1', total_tfbs: '12', score_threshold: '80' }] },
    }),
  })
  assert.equal(data.record.models[0].jaspar_id, 'MA0139.1')
}

{
  const data = await runUnibind({
    action: 'region', genome: 'hg38', chrom: 'chr17', start: 100, end: 200, tf_name: 'TP53', collection: 'robust',
  }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /track=UniBind/)
      assert.match(url, /UniBind_hubs_Robust/)
      return ok({
        itemsReturned: 2,
        UniBind: [
          { chrom: 'chr17', chromStart: 110, chromEnd: 120, name: 'GSE_cell_TP53_MA0106.3', strand: '-' },
          { chrom: 'chr17', chromStart: 130, chromEnd: 140, name: 'GSE_cell_CTCF_MA0139.1', strand: '+' },
        ],
      })
    },
  })
  assert.equal(data.sites.length, 1)
  assert.equal(data.sites[0].tf, 'TP53')
  assert.equal(data.sites[0].jaspar_id, 'MA0106.3')
  assert.match(data.note, /not a clinical classification/)
}

{
  let called = false
  const data = await runUnibind({ action: 'region', genome: 'hg19', chrom: 'chr17', start: 1, end: 2 }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /hg19/)
  assert.equal(called, false)
}

console.log('gene regulation ok')
