import type { AstNode, AstNodeLocator, LangiumDocument, LangiumDocuments, ReferenceDescription } from 'langium'
import type { Position, Range, RenameParams, TextDocumentPositionParams, WorkspaceEdit } from 'vscode-languageserver'
import type { LikeC4Services } from '../module'
import { AstUtils, CstUtils, GrammarAST } from 'langium'
import { DefaultRenameProvider } from 'langium/lsp'
import { TextEdit } from 'vscode-languageserver'
import { ast } from '../ast'
import { isLikeC4Builtin } from '../likec4lib'

/**
 * `instanceOf cloud.api` has no name of its own, it is referenced by the name of the element
 */
const isUnnamedInstance = (node: AstNode | undefined): node is ast.DeployedInstance =>
  ast.isDeployedInstance(node) && !node.name

/**
 * Renames a symbol with everything that takes its name from it.
 * The default provider replaces each reference as a whole, including the `#` of tags and `this`.
 */
export class LikeC4RenameProvider extends DefaultRenameProvider {
  protected readonly langiumDocuments: LangiumDocuments
  protected readonly astNodeLocator: AstNodeLocator

  constructor(services: LikeC4Services) {
    super(services)
    this.langiumDocuments = services.shared.workspace.LangiumDocuments
    this.astNodeLocator = services.workspace.AstNodeLocator
  }

  override async rename(document: LangiumDocument, params: RenameParams): Promise<WorkspaceEdit | undefined> {
    const target = this.findRenameTarget(document, params.position)
    if (!target) {
      return undefined
    }
    const newName = ast.isTag(target) ? params.newName.replace(/^#/, '') : params.newName
    const changes: Record<string, TextEdit[]> = {}
    const addEdit = (uri: string, edit: TextEdit) => (changes[uri] ??= []).push(edit)

    if (isUnnamedInstance(target) && target.$cstNode) {
      const name = TextEdit.insert(target.$cstNode.range.start, `${newName} = `)
      addEdit(AstUtils.getDocument(target).uri.toString(), name)
    }
    for (const reference of this.referencesByName(target)) {
      const text = this.textOf(reference)
      if (!this.isSelfReference(text, target)) {
        const edit = TextEdit.replace(reference.segment.range, text.startsWith('#') ? `#${newName}` : newName)
        addEdit(reference.sourceUri.toString(), edit)
      }
    }
    return { changes }
  }

  override prepareRename(document: LangiumDocument, params: TextDocumentPositionParams): Range | undefined {
    return this.findRenameTarget(document, params.position)
      ? this.renameNodeRange(document, params.position)
      : undefined
  }

  /**
   * Finds the node whose name is under the cursor, if it can be renamed
   */
  protected findRenameTarget(document: LangiumDocument, position: Position): AstNode | undefined {
    const root = document.parseResult.value.$cstNode
    const offset = document.textDocument.offsetAt(position)
    const leaf = CstUtils.findDeclarationNodeAtOffset(root, offset, this.grammarConfig.nameRegexp)
    if (!leaf) {
      return undefined
    }
    const declaration = this.references.findDeclarations(leaf)[0]
    const target = ast.isImported(declaration) ? declaration.imported.ref : declaration
    return target && this.isRenamable(target) && !this.isSelfReference(leaf.text, target) ? target : undefined
  }

  protected isRenamable(node: AstNode): boolean {
    return !this.isNamedByKeyword(node) && !isLikeC4Builtin(AstUtils.getDocument(node))
  }

  /**
   * Blocks such as `model { }` use their keyword as the name
   */
  protected isNamedByKeyword(node: AstNode): boolean {
    return GrammarAST.isKeyword(this.nameProvider.getNameNode(node)?.grammarSource)
  }

  /**
   * `this` or `it`, unless that is the real name of the node
   */
  protected isSelfReference(text: string, node: AstNode): boolean {
    return (text === 'this' || text === 'it') && this.nameProvider.getName(node) !== text
  }

  /**
   * References to the node, and to imports and instances that take their name from it
   */
  protected *referencesByName(node: AstNode): Generator<ReferenceDescription> {
    const includeDeclaration = !ast.isImported(node) && !isUnnamedInstance(node)
    for (const reference of this.references.findReferences(node, { includeDeclaration })) {
      yield reference
      const namesake = this.findNamesake(reference)
      if (namesake) {
        yield* this.referencesByName(namesake)
      }
    }
  }

  /**
   * Import or unnamed instance that takes its name from the reference
   */
  protected findNamesake({ sourceUri, sourcePath }: ReferenceDescription): AstNode | undefined {
    const document = this.langiumDocuments.getDocument(sourceUri)
    const source = document && this.astNodeLocator.getAstNode(document.parseResult.value, sourcePath)
    if (ast.isImported(source)) {
      return source
    }
    const instance = AstUtils.getContainerOfType(source, ast.isDeployedInstance)
    return isUnnamedInstance(instance) && instance.target.modelElement === source ? instance : undefined
  }

  protected textOf({ sourceUri, segment }: ReferenceDescription): string {
    return this.langiumDocuments.getDocument(sourceUri)?.textDocument.getText(segment.range) ?? ''
  }
}
