// Local stub (see VENDORED.md): Proread reads EPUB only. view.js names this
// module in a dynamic import() the bundler must be able to resolve.
const unsupported = () => { throw new Error("unsupported format") }
export const makePDF = unsupported
export const makeFB2 = unsupported
export const makeComicBook = unsupported
export const isMOBI = async () => false
export class MOBI { constructor() { unsupported() } }
