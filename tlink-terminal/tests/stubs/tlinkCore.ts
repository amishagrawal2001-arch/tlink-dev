// The parts of tlink-core the tested files use: the real ones where they stand
// on their own, empty classes for the services (each test passes its own).
export { SubscriptionContainer } from '../../../tlink-core/src/components/base.component'
export { UTF8Splitter } from '../../../tlink-core/src/utfSplitter'
export { isEncryptedSecret } from '../../../tlink-core/src/secrets'

export enum Platform {
    Linux = 'Linux',
    macOS = 'macOS',
    Windows = 'Windows',
    Web = 'Web',
}

export class BaseTabComponent {}
export class LogService {}
export class NotificationsService {}
export class CommandProvider {}
export class SplitTabComponent {}
export class ProfileProvider {}
export class TabContextMenuItemProvider {}
