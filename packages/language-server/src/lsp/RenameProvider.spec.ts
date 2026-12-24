import type { LikeC4LangiumDocument } from '../ast'
import { entries, mapValues } from 'remeda'
import { describe, expect, it } from 'vitest'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { createMultiProjectTestServices } from '../test'

const CURSOR = '<|>'

type Sources = Record<string, string>

async function createProjects(sources: Sources) {
  const t = await createMultiProjectTestServices(mapValues(sources, model => ({ model })))
  const { errors } = await t.validateAll()
  expect(errors).toEqual([])
  return {
    services: t.services,
    documents: mapValues(t.projects, project => project['model']!),
    [Symbol.asyncDispose]: t[Symbol.asyncDispose],
  }
}

/**
 * Puts the cursor at `<|>` and returns what the editor asks from the provider
 */
async function atCursor(sources: Sources) {
  const [project, source] = entries(sources).find(([, source]) => source.includes(CURSOR))!
  const t = await createProjects(mapValues(sources, source => source.replace(CURSOR, '')))
  const document = t.documents[project]!
  const word = source.slice(source.indexOf(CURSOR)).slice(CURSOR.length)
  const position = document.textDocument.positionAt(document.textDocument.getText().indexOf(word))
  return { ...t, document, params: { textDocument: { uri: document.uri.toString() }, position } }
}

/**
 * Renames the symbol at the cursor, checks that the result is still valid and returns the new sources
 */
async function rename(sources: Sources, newName: string) {
  await using t = await atCursor(sources)
  const edit = await t.services.lsp.RenameProvider!.rename(t.document, { ...t.params, newName })
  const applyEdits = ({ uri, textDocument }: LikeC4LangiumDocument) =>
    TextDocument.applyEdits(textDocument, edit?.changes?.[uri.toString()] ?? [])
  const renamed = mapValues(t.documents, applyEdits)
  await using _valid = await createProjects(renamed)
  return renamed
}

describe('LikeC4RenameProvider', () => {
  const spec = `
specification {
  element system
  element component
  deploymentNode node
  relationship async
  tag old
}`

  // Issue #1819
  describe('tags', () => {
    const source = (tag: string, cursor: { spec?: string; model?: string } = {}) => `
specification {
  element system
  tag ${cursor.spec ?? ''}${tag}
}
model {
  cloud = system {
    #${cursor.model ?? ''}${tag}
  }
}
views {
  view index {
    include element.tag = #${tag}, * where tag is not #${tag}
  }
}`

    it.each([
      ['in the specification', { spec: CURSOR }, 'legacy'],
      ['in the model', { model: CURSOR }, 'legacy'],
      ['with # in the new name', { model: CURSOR }, '#legacy'],
    ])('keeps # when renamed %s', async (_, cursor, newName) => {
      expect(await rename({ a: source('old', cursor) }, newName)).toEqual({ a: source('legacy') })
    })
  })

  describe('elements', () => {
    it('keeps "this" and "it"', async () => {
      const source = (api: string) => `${spec}
model {
  cloud = system {
    ui = component
    ${api} = component {
      this -> ui
      it -[async]-> ui
    }
  }
}`
      expect(await rename({ a: source(`${CURSOR}api`) }, 'backend')).toEqual({ a: source('backend') })
    })

    it('renames references to unnamed instances', async () => {
      const source = (api: string, cloud = 'cloud') => `${spec}
model {
  ${cloud} = system {
    ${api} = component
    ui = component
  }
}
deployment {
  node eu {
    ui1 = instanceOf ${cloud}.ui
    instanceOf ${cloud}.${api}
    ui1 -> ${api}
  }
  node us {
    api1 = instanceOf ${cloud}.${api}
  }
  eu.${api} -> us.api1
}
views {
  deployment view index {
    include eu.${api}, us.api1
  }
}`
      const before = source('api')
      expect(await rename({ a: before.replace('api =', `${CURSOR}api =`) }, 'backend')).toEqual({
        a: source('backend'),
      })
      expect(await rename({ a: before.replace('cloud =', `${CURSOR}cloud =`) }, 'platform')).toEqual({
        a: source('api', 'platform'),
      })
    })

    it('renames references in projects that import the element', async () => {
      const a = (name: string) => `${spec}
model {
  ${name} = system {
    api = component
  }
}`
      const b = (name: string, cursor = '') => `
import { ${name} } from 'a'
${spec}
model {
  shop = system
  shop -> ${cursor}${name}
  shop -> ${name}.api
}
deployment {
  node eu {
    instanceOf ${name}
  }
  node us {
    instanceOf shop
    shop -> eu.${name}
  }
}`
      const renamed = { a: a('platform'), b: b('platform') }
      expect(await rename({ a: a(`${CURSOR}cloud`), b: b('cloud') }, 'platform')).toEqual(renamed)
      expect(await rename({ a: a('cloud'), b: b('cloud', CURSOR) }, 'platform')).toEqual(renamed)
    })
  })

  describe('deployment instances', () => {
    const source = (instance: string, name: string) => `${spec}
model {
  cloud = system {
    api = component
  }
}
deployment {
  node eu {
    ${instance}
  }
  node us {
    instanceOf cloud.api
    api -> eu.${name}
  }
}`

    it('renames a named instance', async () => {
      expect(await rename({ a: source('api1 = instanceOf cloud.api', `${CURSOR}api1`) }, 'primary')).toEqual({
        a: source('primary = instanceOf cloud.api', 'primary'),
      })
    })

    it('gives a name to an unnamed instance and keeps the element', async () => {
      expect(await rename({ a: source('instanceOf cloud.api', `${CURSOR}api`) }, 'primary')).toEqual({
        a: source('primary = instanceOf cloud.api', 'primary'),
      })
    })
  })

  it('renames a tag that is really named "it"', async () => {
    const source = (tag: string, cursor = '') => `
specification {
  element system
  tag ${tag}
}
model {
  cloud = system {
    #${cursor}${tag}
  }
}`
    expect(await rename({ a: source('it', CURSOR) }, 'infra')).toEqual({ a: source('infra') })
  })

  it.each([
    ['bundled icon', `${spec}\nmodel {\n  a = system {\n    icon ${CURSOR}aws:lambda\n  }\n}`],
    ['keyword', `${spec}\n${CURSOR}model {\n}`],
    ['"this"', `${spec}\nmodel {\n  a = system\n  b = system {\n    ${CURSOR}this -> a\n  }\n}`],
  ])('refuses to rename %s', async (_, source) => {
    await using t = await atCursor({ a: source })
    const provider = t.services.lsp.RenameProvider!
    expect(await provider.prepareRename(t.document, t.params)).toBeUndefined()
    expect(await provider.rename(t.document, { ...t.params, newName: 'renamed' })).toBeUndefined()
  })
})
