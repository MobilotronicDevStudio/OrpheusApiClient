/**
 * Pins what each importer and exporter produces today, so restructuring the
 * converters can't change a collection someone imports.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { ApiBodyType } from '@shared/models/api/apiBodyType'
import { ApiHttpVerb } from '@shared/models/api/apiHttpVerb'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ApiRequestCommon } from '@shared/models/api/apiRequestCommon'
import { Dictionary } from '@shared/common/dictionary'
import { CurlImporter } from '@shared/importExport/curlConverter'
import { OpenApiImporter } from '@shared/importExport/openApiConverter'
import { PostmanExporter, PostmanImporter } from '@shared/importExport/postmanConverter'
import { maskIds } from '../../idHelpers'

const SAMPLES = join(__dirname, '../../../../samples/storefront')
const STOREFRONT = readFileSync(join(SAMPLES, 'Storefront API.json'), 'utf8')
const LOCAL_ENVIRONMENT = readFileSync(join(SAMPLES, 'Local environment.postman.json'), 'utf8')

/** A collection as saved, with its generated ids replaced so snapshots are stable. */
function saved(collection: ApiCollection): unknown {
  return maskIds(JSON.parse(collection.toJSONString()))
}

describe('cURL import', () => {
  it.each([
    ['a plain GET', `curl https://api.example.com/items`],
    ['method, headers and a JSON body', `curl -X POST https://api.example.com/items -H 'Content-Type: application/json' -H "Accept: application/json" -d '{"name":"Ada"}'`],
    ['basic auth', `curl -u ada:lovelace https://api.example.com/me`],
    ['a bearer header', `curl https://api.example.com/me -H 'Authorization: Bearer abc.def'`],
    ['GET with data as query', `curl -G https://api.example.com/search -d q=orpheus -d page=2`],
    ['an explicit --url and ignored flags', `curl --compressed -s -L --url https://api.example.com/x --request DELETE`],
    ['line continuations', `curl -X PUT \\\n  https://api.example.com/items/1 \\\n  --data-raw 'plain text'`],
    ['--data-binary and --insecure', `curl -k --data-binary '@file.bin' https://api.example.com/upload`],
    ['two commands', `curl https://api.example.com/a\ncurl -X POST https://api.example.com/b`],
  ])('imports %s', (_label, command) => {
    expect(saved(CurlImporter.importCollection(command))).toMatchSnapshot()
  })

  it('rejects text with no curl command', () => {
    expect(() => CurlImporter.importCollection('wget https://example.com')).toThrowErrorMatchingSnapshot()
  })
})

describe('OpenAPI import', () => {
  const openApi3 = {
    openapi: '3.0.3',
    info: { title: 'Pets', description: 'A pet store', version: '1.0.0' },
    servers: [{ url: 'https://pets.example.com/v1' }],
    paths: {
      '/pets': {
        get: {
          tags: ['pets'], summary: 'List pets', operationId: 'listPets',
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }, { name: 'X-Trace', in: 'header' }],
        },
        post: {
          tags: ['pets'], summary: 'Create a pet',
          requestBody: { content: { 'application/json': { example: { name: 'Rex' } } } },
        },
      },
      '/pets/{petId}': {
        get: { tags: ['pets'], summary: 'Get a pet', parameters: [{ name: 'petId', in: 'path', required: true }] },
        delete: { summary: 'Delete a pet' },
      },
      '/health': { get: { summary: 'Health' } },
    },
  }

  it('imports an OpenAPI 3 document as JSON', () => {
    expect(saved(OpenApiImporter.importCollection(JSON.stringify(openApi3)))).toMatchSnapshot()
  })

  it('imports the same document as YAML', () => {
    const yaml = [
      'openapi: 3.0.3',
      'info:',
      '  title: Pets',
      'paths:',
      '  /pets:',
      '    get:',
      '      summary: List pets',
    ].join('\n')
    expect(saved(OpenApiImporter.importCollection(yaml))).toMatchSnapshot()
  })

  it('imports a Swagger 2 document', () => {
    const swagger = {
      swagger: '2.0',
      info: { title: 'Legacy', version: '1' },
      host: 'legacy.example.com', basePath: '/api', schemes: ['https'],
      paths: { '/things': { get: { summary: 'Things' }, post: { summary: 'Add', parameters: [{ in: 'body', name: 'body', schema: { example: { a: 1 } } }] } } },
    }
    expect(saved(OpenApiImporter.importCollection(JSON.stringify(swagger)))).toMatchSnapshot()
  })

  it('rejects a document that is not OpenAPI or Swagger', () => {
    expect(() => OpenApiImporter.importCollection('{"hello":"world"}')).toThrowErrorMatchingSnapshot()
  })
})

describe('Postman', () => {
  it('exports the sample collection', () => {
    const collection = ApiCollection.fromJSON(STOREFRONT)
    expect(JSON.parse(PostmanExporter.toJson(collection))).toMatchSnapshot()
  })

  it('exports the sample collection as YAML', () => {
    const collection = ApiCollection.fromJSON(STOREFRONT)
    expect(PostmanExporter.toYaml(collection)).toMatchSnapshot()
  })

  it('imports its own export', () => {
    const exported = PostmanExporter.toJson(ApiCollection.fromJSON(STOREFRONT))
    expect(saved(PostmanImporter.importCollectionText(exported))).toMatchSnapshot()
  })

  it('imports a hand-written v2.1 collection', () => {
    const doc = {
      info: { name: 'Hand written', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      variable: [{ key: 'baseUrl', value: 'https://api.example.com' }],
      auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] },
      item: [
        {
          name: 'Folder',
          item: [{
            name: 'Nested',
            request: {
              method: 'PATCH',
              url: { raw: '{{baseUrl}}/items/1?draft=true', query: [{ key: 'draft', value: 'true' }] },
              header: [{ key: 'X-Mode', value: 'fast' }, { key: 'X-Off', value: 'no', disabled: true }],
              body: { mode: 'raw', raw: '{"a":1}', options: { raw: { language: 'json' } } },
              auth: { type: 'basic', basic: [{ key: 'username', value: 'ada' }, { key: 'password', value: 'pw' }] },
            },
          }],
        },
        { name: 'Top', request: { method: 'GET', url: 'https://api.example.com/top' } },
        { name: 'Api key', request: { method: 'GET', url: 'https://api.example.com/k', auth: { type: 'apikey', apikey: [{ key: 'key', value: 'X-Key' }, { key: 'value', value: 'v' }] } } },
      ],
    }
    expect(saved(PostmanImporter.importCollectionText(JSON.stringify(doc)))).toMatchSnapshot()
  })

  it('imports the sample environment', () => {
    const environment = PostmanImporter.importEnvironmentText(LOCAL_ENVIRONMENT)
    expect({ ...JSON.parse(JSON.stringify(environment)), Id: '<id>' }).toMatchSnapshot()
  })
})

describe('Postman form bodies', () => {
  function formRequest(type: string): ApiCollection {
    const fields = new Dictionary<string, any>()
    fields.set('name', 'Ada')
    fields.set('city', '{{city}}')
    const version = new Dictionary<string, any>()
    version.set('type', type)
    version.set('content', fields)
    const request = new ApiRequest()
    request.Name = 'Form'
    request.Verb = ApiHttpVerb.POST
    request.URL = 'https://api.example.com/form'
    request.Body = new Dictionary<string, any>()
    request.Body.set('Default', version)
    request.SelectedBodyVersion = 'Default'
    const collection = new ApiCollection('Forms', '', 'col-forms')
    collection.Requests = [request]
    return collection
  }

  function exportedBody(collection: ApiCollection): unknown {
    return JSON.parse(PostmanExporter.toJson(collection)).item[0].request.body
  }

  it('exports a url-encoded body as fields, not as text', () => {
    expect(exportedBody(formRequest(ApiBodyType.FORM_URLENCODED))).toEqual({
      mode: 'urlencoded',
      urlencoded: [{ key: 'name', value: 'Ada' }, { key: 'city', value: '{{city}}' }],
    })
  })

  it('exports a multipart body as text fields', () => {
    expect(exportedBody(formRequest(ApiBodyType.FORM_DATA))).toEqual({
      mode: 'formdata',
      formdata: [{ key: 'name', value: 'Ada', type: 'text' }, { key: 'city', value: '{{city}}', type: 'text' }],
    })
  })

  it.each([ApiBodyType.FORM_URLENCODED, ApiBodyType.FORM_DATA])('imports a %s body it exported', type => {
    const imported = PostmanImporter.importCollectionText(PostmanExporter.toJson(formRequest(type))).Requests[0]
    const version = ApiRequestCommon.selectedBody(imported)
    expect(version?.type).toBe(type)
    expect(ApiRequestCommon.readFormEntries(version?.content)).toEqual([['name', 'Ada'], ['city', '{{city}}']])
  })

  it('skips disabled fields and file fields on import', () => {
    const doc = {
      info: { name: 'Files', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      item: [{
        name: 'Upload',
        request: {
          method: 'POST', url: 'https://api.example.com/upload',
          body: { mode: 'formdata', formdata: [
            { key: 'title', value: 'Report', type: 'text' },
            { key: 'draft', value: 'yes', disabled: true },
            { key: 'file', src: '/tmp/report.pdf', type: 'file' },
          ] },
        },
      }],
    }
    const version = ApiRequestCommon.selectedBody(PostmanImporter.importCollectionText(JSON.stringify(doc)).Requests[0])
    expect(ApiRequestCommon.readFormEntries(version?.content)).toEqual([['title', 'Report']])
  })

  it('exports a legacy flat body instead of failing', () => {
    const collection = formRequest(ApiBodyType.RAW)
    const legacy = new Dictionary<string, any>()
    legacy.set('type', ApiBodyType.JSON)
    legacy.set('content', '{"a":1}')
    collection.Requests[0].Body = legacy
    expect(exportedBody(collection)).toEqual({ mode: 'raw', raw: '{"a":1}' })
  })
})
