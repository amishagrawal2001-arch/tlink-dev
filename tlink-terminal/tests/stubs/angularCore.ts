// Angular's decorators, doing nothing: the tests create the classes themselves.
const decorator = () => () => undefined

export const Component = decorator
export const HostBinding = decorator
export const Inject = decorator
export const Injectable = decorator
export const Input = decorator
export const Optional = decorator
export const ViewChild = decorator
export class Injector {}
export class NgZone {}
