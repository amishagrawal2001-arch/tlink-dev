/**
 * Plugins that don't come with NexTerm were built for Angular 15 (Tabby still
 * uses it). They get a version of `@angular/core` that keeps what they rely on.
 */

/** Removed in Angular 20. The numbers are still understood by `Injector.get()`. */
const InjectFlags = { Default: 0, Host: 1, Self: 2, SkipSelf: 4, Optional: 8 }

/**
 * An "@" in a text that Angular 17+ would read as the start of a block, such as
 * in "admin@fortigate" ("@for"). Real blocks and animations are left alone.
 */
const FALSE_BLOCK = /(?<![[(*\s])@(?=(?:if|else|for|switch|case|default|empty|defer|placeholder|loading|error|let))(?!\w+\s*[({=]|let\s)/g

export function templateForNewAngular (template: string): string {
    return template.replace(FALSE_BLOCK, '&#64;')
}

/** Since Angular 19 a component stands alone unless it says otherwise; before, it belonged to a module. */
function withOldDefaults (metadata: any): any {
    if (!metadata || metadata.standalone !== undefined || metadata.imports) {
        return metadata
    }
    const result = { ...metadata, standalone: false }
    if (typeof result.template === 'string') {
        result.template = templateForNewAngular(result.template)
    }
    return result
}

export function angularCoreForPlugins (core: Record<string, any>): Record<string, any> {
    const result = { ...core, InjectFlags: core.InjectFlags ?? InjectFlags }
    // Decorators, for plugins whose templates are compiled when the app starts…
    for (const name of ['Component', 'Directive', 'Pipe']) {
        result[name] = Object.assign((metadata?: any) => core[name](withOldDefaults(metadata ?? {})), core[name])
    }
    // …and the calls that a compiled plugin makes instead.
    for (const name of ['ɵɵdefineComponent', 'ɵɵdefineDirective', 'ɵɵdefinePipe']) {
        result[name] = (definition: any) => core[name]({ ...definition, standalone: definition.standalone ?? false })
    }
    return result
}
