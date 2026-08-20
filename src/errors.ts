/** 共享错误类型。 */
export class DreamError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'DreamError'
    this.code = code
  }
}
