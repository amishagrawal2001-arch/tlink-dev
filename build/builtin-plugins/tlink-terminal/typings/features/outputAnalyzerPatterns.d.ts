export interface OutputAnalyzerPattern {
    regex: string;
    suggestion: string;
    severity: 'info' | 'warning' | 'error';
}
export declare const DEFAULT_OUTPUT_ANALYZER_PATTERNS: OutputAnalyzerPattern[];
