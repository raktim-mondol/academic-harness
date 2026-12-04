#!/usr/bin/env python3
"""Decide how to fetch one paper. No network.

Prints a JSON plan. Exit 0 for paper_download or search. Exit 2 for refuse.
A publisher HTML or login URL is refuse: the caller must not open it.
"""
import json
import re
import sys

DOI = re.compile(r'\b(10\.\d{4,9}/[^\s?#]+)', re.I)
ARXIV_ID = re.compile(
    r'(?:arxiv(?:\.org)?/(?:abs|pdf)/|arxiv:\s*)([a-z-]+(?:\.[a-z-]+)?/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?',
    re.I,
)
BARE_ARXIV = re.compile(r'^(?:arxiv:\s*)?(\d{4}\.\d{4,5})(?:v\d+)?$', re.I)
BARE_PMID = re.compile(r'^pmid:\s*(\d{5,9})$', re.I)
PDF_URL = re.compile(r'^https?://\S+\.pdf(?:\?\S*)?$', re.I)
LOGIN = re.compile(
    r'(login|signin|sign-in|shibboleth|saml|accessdenied|subscribe|paywall)',
    re.I,
)
LANDING_HOST = re.compile(
    r'(?:^|\.)(?:nature|sciencedirect|springer|wiley|ieee|acs|tandfonline|oup|cell|science|tandfonline)\.(?:com|org|net)$',
    re.I,
)


def _doi(value):
    match = DOI.search(value)
    if not match:
        return None
    return match.group(1).rstrip('.,)')


def plan(raw):
    text = ' '.join(raw.split())
    if not text:
        return {'action': 'refuse', 'reason': 'empty input'}
    lowered = text.lower()
    if lowered.startswith('http://') or lowered.startswith('https://'):
        if LOGIN.search(text):
            return {'action': 'refuse', 'reason': 'login or paywall URL; ask for a DOI or an uploaded file'}
        doi = _doi(text) if 'doi.org' in lowered else None
        if doi:
            return {'action': 'paper_download', 'args': {'doi': doi}, 'reason': 'DOI URL'}
        arxiv = ARXIV_ID.search(text)
        if arxiv:
            return {'action': 'paper_download', 'args': {'arxiv_id': arxiv.group(1)}, 'reason': 'arXiv URL'}
        if PDF_URL.match(text):
            return {'action': 'paper_download', 'args': {'url': text}, 'reason': 'direct PDF URL'}
        host = re.sub(r'^https?://', '', lowered).split('/')[0].split(':')[0]
        if LANDING_HOST.search(host):
            return {
                'action': 'refuse',
                'reason': 'publisher landing page; pass the DOI to paper_download and do not open the page',
            }
        return {
            'action': 'refuse',
            'reason': 'not a direct PDF URL; pass a DOI, arXiv id, PMID, or PMCID',
        }
    doi = _doi(text)
    if doi and text.strip() == doi or (doi and text.strip().lower().startswith('doi:')):
        return {'action': 'paper_download', 'args': {'doi': doi}, 'reason': 'DOI'}
    if doi and len(text) < 80 and ' ' not in text.strip():
        return {'action': 'paper_download', 'args': {'doi': doi}, 'reason': 'DOI'}
    arxiv = BARE_ARXIV.match(text.strip()) or ARXIV_ID.fullmatch(text.strip())
    if arxiv:
        return {'action': 'paper_download', 'args': {'arxiv_id': arxiv.group(1)}, 'reason': 'arXiv id'}
    pmc = re.fullmatch(r'(?:pmcid:\s*)?(PMC\d+)', text.strip(), re.I)
    if pmc:
        return {'action': 'paper_download', 'args': {'pmcid': pmc.group(1).upper()}, 'reason': 'PMCID'}
    pmid = BARE_PMID.match(text.strip())
    if pmid:
        return {'action': 'paper_download', 'args': {'pmid': pmid.group(1)}, 'reason': 'PMID'}
    bare_pmid = re.fullmatch(r'\d{5,9}', text.strip())
    if bare_pmid:
        return {'action': 'paper_download', 'args': {'pmid': bare_pmid.group(0)}, 'reason': 'PMID'}
    if DOI.search(text) is None and len(text.split()) >= 3:
        return {
            'action': 'search',
            'reason': 'title; search, then plan again with the DOI. Do not download by title.',
        }
    return {'action': 'refuse', 'reason': 'unrecognized identifier; do not guess a PDF URL'}


def main(argv):
    raw = ' '.join(argv).strip() or sys.stdin.read()
    result = plan(raw)
    json.dump(result, sys.stdout)
    sys.stdout.write('\n')
    return 0 if result['action'] in ('paper_download', 'search') else 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
