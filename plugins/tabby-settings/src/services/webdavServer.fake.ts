import type { HttpRequestOptions, HttpResponse } from 'tabby-core'

/** A WebDAV folder at `/dav/tabby/` in memory, answering as `Backend.http` */
export class FakeWebDAVServer {
    files = new Map<string, { content: string, etag: string, modified: string }>()
    calls: HttpRequestOptions[] = []
    /** Runs before each request, to write as another machine would in between */
    before: ((options: HttpRequestOptions) => void)|null = null
    /** Honours `If-Match` and `If-None-Match` on PUT; some servers don't */
    conditions = true
    /** Sends an ETag with a PUT's answer; Apache doesn't */
    putETag = true
    /** What an ETag looks like on the wire */
    wireETag: (etag: string) => string = etag => etag
    private revision = 0

    constructor (readonly authorization = 'Basic ' + btoa('ann:pw')) { }

    write (name: string, content: string): void {
        const n = ++this.revision
        this.files.set(name, { content, etag: `"r${n}"`, modified: new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toUTCString() })
    }

    of (method: string): HttpRequestOptions[] {
        return this.calls.filter(call => call.method === method)
    }

    request = async (options: HttpRequestOptions): Promise<HttpResponse> => {
        this.before?.(options)
        this.calls.push(options)
        const answer = (status: number, body = '', headers: Record<string, string> = {}) => ({ status, statusText: `S${status}`, headers, body })
        const headers = options.headers ?? {}
        if (headers.Authorization !== this.authorization) {
            return answer(401)
        }
        const path = new URL(options.url).pathname
        if (!path.startsWith('/dav/tabby/')) {
            return answer(404)
        }
        const name = decodeURIComponent(path.slice('/dav/tabby/'.length))
        const file = this.files.get(name)
        const etag = file ? this.wireETag(file.etag) : ''
        switch (options.method) {
            case 'PROPFIND':
                return answer(207, this.listing(headers.Depth === '1'))
            case 'GET':
                if (!file) {
                    return answer(404)
                }
                if (headers['If-None-Match']?.replace('W/', '') === file.etag) {
                    return answer(304, '', { etag })
                }
                return answer(200, file.content, { ...etag ? { etag } : {}, 'last-modified': file.modified })
            case 'PUT':
                if (this.conditions && (
                    headers['If-None-Match'] === '*' && file ||
                    headers['If-Match'] !== undefined && headers['If-Match'] !== file?.etag
                )) {
                    return answer(412)
                }
                this.write(name, options.body ?? '')
                return answer(file ? 204 : 201, '', this.putETag ? { etag: this.files.get(name)!.etag } : {})
            case 'DELETE':
                return answer(this.files.delete(name) ? 204 : 404)
        }
        return answer(405)
    }

    private listing (children: boolean): string {
        const entry = (href: string, properties: string) =>
            `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${properties}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
        const files = children ? [...this.files].map(([name, file]) => entry(
            `/dav/tabby/${encodeURIComponent(name)}`,
            `<D:resourcetype/><D:getlastmodified>${file.modified}</D:getlastmodified><D:getetag>${this.wireETag(file.etag)}</D:getetag>`,
        )) : []
        const folder = '<D:resourcetype><D:collection/></D:resourcetype>'
        return `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${entry('/dav/tabby/', folder)}${children ? entry('/dav/tabby/old.yaml/', folder) : ''}${files.join('')}</D:multistatus>`
    }
}
