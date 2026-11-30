# جامع الفقه الإسلامي — static demo

Static-first build of the Fiqh encyclopedia: **no server, no database** at request time.

- Reader: 108 books, 257,662 pages, 351,222 margins as brotli/gzip shards
- Search: client-side over sharded postings (488k tokens / 96.5M postings), realtime
- Fiqh index annotations: 7.5M tag links + see-also pairs per page/part
- Corpus sizes: reader 232 MB br · search 103.6 MB br · annotations 46.4 MB br

Demo only: content is the public-domain classical corpus; the app fetches small shards on demand.
