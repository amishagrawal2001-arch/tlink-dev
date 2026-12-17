import { buildNetworkSystemPrompt } from '../src/prompts/networkSystemPrompt'

function base (overrides: Partial<Parameters<typeof buildNetworkSystemPrompt>[0]> = {}) {
    return buildNetworkSystemPrompt({
        vendorLabel: 'Juniper',
        variantLabel: 'Junos',
        safePrefixes: 'show, request, monitor',
        inAgentMode: false,
        ...overrides,
    })
}

describe('buildNetworkSystemPrompt', () => {
    describe('shared body (both modes)', () => {
        it('names the vendor and variant', () => {
            const out = base({ vendorLabel: 'Cisco IOS XR', variantLabel: 'XR 7.x' })
            expect(out).toContain('Cisco IOS XR devices (XR 7.x)')
        })

        it('lists the safe prefixes verbatim', () => {
            const out = base({ safePrefixes: 'show, display, ping' })
            expect(out).toContain('Preferred command prefixes for this variant: show, display, ping.')
        })

        it('keeps commands read-only but lets the model draft configuration as text, in BOTH modes', () => {
            for (const inAgentMode of [true, false]) {
                const out = base({ inAgentMode })
                expect(out).toContain('must be read-only or diagnostic')
                expect(out).toContain('When the user asks for a configuration change, draft it')
                expect(out).toContain('```text code block')
                expect(out).toContain('You cannot apply configuration here')
                expect(out).not.toContain('Never suggest configuration changes')
            }
        })

        it('includes the anti-fabrication rules in BOTH modes', () => {
            const expected = [
                'CRITICAL: Never fabricate command output',
                'Only reference values that appear verbatim',
                'Do not produce plausible-looking tables',
            ]
            for (const clause of expected) {
                expect(base({ inAgentMode: true })).toContain(clause)
                expect(base({ inAgentMode: false })).toContain(clause)
            }
        })

        it('says the app notes on earlier replies list commands that really ran, in BOTH modes', () => {
            for (const inAgentMode of [true, false]) {
                expect(base({ inAgentMode })).toContain('Earlier replies may end with a "[Note from the app')
                expect(base({ inAgentMode })).toContain('never say an earlier reply ran nothing or made up its results')
            }
        })

        it('is a single space-joined line (no newlines)', () => {
            expect(base()).not.toMatch(/\n/)
            expect(base({ inAgentMode: true })).not.toMatch(/\n/)
        })
    })

    describe('agent mode', () => {
        const prompt = base({ inAgentMode: true })

        it('names the agent tools so the model knows what it has', () => {
            expect(prompt).toContain('run_terminal_command')
            expect(prompt).toContain('list_terminal_targets')
            expect(prompt).toContain('select_terminal_target')
            expect(prompt).toContain('get_terminal_output')
            expect(prompt).toContain('run_on_terminals')
            expect(prompt).toContain('update_plan')
        })

        it('tells the model to CALL the tool instead of asking the user', () => {
            // This is the agent-mode-refuse bug fix, in prompt form:
            // the model must not reply "please run it and share the
            // output" — it has the tool.
            expect(prompt).toMatch(/CALL run_terminal_command.*instead of asking the user/)
        })

        // Opus, auto-run on: "Should I run steps 1–3?" about read-only commands.
        it('with auto-run on, says allowlisted commands run without asking, so not to ask', () => {
            const autoRun = base({ inAgentMode: true, autoRun: true })
            expect(autoRun).toContain('Auto-run is on')
            expect(autoRun).toContain('Do not ask permission to run read-only commands')
            expect(autoRun).toContain('call the tool anyway: the app asks the user to approve it')
        })

        it('says to put a time limit on a command that does not end on its own', () => {
            expect(prompt).toContain('give it a time limit: `timeout 20 <command>` at a shell prompt')
            expect(base({ inAgentMode: false })).not.toContain('timeout 20')
        })

        it('with auto-run off, says each call is approved by the user, so call rather than ask', () => {
            expect(prompt).toContain('Each command you call is shown to the user to approve before it runs')
            expect(prompt).not.toContain('Auto-run is on')
            expect(base({ inAgentMode: false, autoRun: true })).not.toContain('Auto-run is on')
        })

        it('tells the model to say so plainly when a tool returns empty / errors', () => {
            expect(prompt).toContain('If a tool returns an error or empty output, say so plainly')
            expect(prompt).toContain('do not fill the gap with imagined values')
        })

        it('omits the chat-only "Suggested commands:" clause', () => {
            // In agent mode the model should run commands, not list
            // them for the user to paste back.
            expect(prompt).not.toContain('Suggested commands:')
            expect(prompt).not.toContain('wait for the user to paste the output')
        })
    })

    describe('chat-only mode', () => {
        const prompt = base({ inAgentMode: false })

        it('instructs the model to suggest commands and wait for a paste', () => {
            expect(prompt).toContain('Suggested commands:')
            expect(prompt).toContain('wait for the user to paste the output')
            expect(prompt).toContain('Ask before suggesting the user run any command')
        })

        it('asks for bare commands, without backticks, so the cards can run', () => {
            expect(prompt).toContain('exactly as it is typed, without backticks')
            expect(base({ inAgentMode: true })).not.toContain('without backticks')
        })

        it('tells the model it cannot run commands, so it must not write their output', () => {
            expect(prompt).toContain('In this mode you cannot run commands')
            expect(prompt).toContain('Never write output for a command that does not appear in it')
            expect(base({ inAgentMode: true })).not.toContain('In this mode you cannot run commands')
        })

        it('does NOT advertise the agent tools as available (they are not)', () => {
            // The anti-fabrication rule mentions `run_terminal_command`
            // in both modes as a legit value source, so a bare
            // substring check would misfire. What must NOT appear in
            // chat-only mode is the "You have tools (…)" enumeration
            // or the "CALL run_terminal_command" directive.
            expect(prompt).not.toMatch(/You have tools \(/)
            expect(prompt).not.toMatch(/CALL run_terminal_command/)
            expect(prompt).not.toContain('list_terminal_targets')
            expect(prompt).not.toContain('select_terminal_target')
            expect(prompt).not.toContain('get_terminal_output')
            expect(prompt).not.toContain('run_on_terminals')
            expect(prompt).not.toContain('update_plan')
        })

        it('does NOT contain the old canned-refusal phrase', () => {
            // Regression guard: an older revision baked
            // "I don't have that output yet — please run the command
            // and share the result" into the prompt. The model
            // over-applied it to any under-informed request. The
            // deterministic bare-confirmation guard in sendPrompt
            // handles the real case; this phrase must not reappear
            // in the prompt.
            expect(prompt).not.toContain("I don't have that output yet")
            expect(prompt).not.toContain('respond with exactly')
        })
    })

    describe('configuration changes', () => {
        it('with the config tools, tells the agent to use them, with the rollback minutes', () => {
            const out = base({ inAgentMode: true, configChanges: { minutes: 7 } })
            expect(out).toContain('make it with propose_config_change')
            expect(out).toContain('Junos, Arista EOS, Cisco IOS / IOS XE, NX-OS or IOS XR')
            expect(out).toContain('without configure terminal, end, commit or write memory')
            expect(out).toContain('a switch port takes an IP address only after no switchport')
            expect(out).toContain('On NX-OS and IOS XR the terminal stays in configuration mode')
            expect(out).toContain('For other devices, draft the lines')
            expect(out).toContain('after 7 minutes unless confirmed')
            expect(out).toContain('confirm_config_change')
            expect(out).toContain('rollback_config_change')
            expect(out).toContain('Never send configuration commands with run_terminal_command')
            expect(out).not.toContain('You cannot apply configuration here')
            expect(out).not.toContain('turn on "Allow configuration changes"')
        })

        it('without them, drafts as text and points the agent at the setting', () => {
            const agent = base({ inAgentMode: true })
            expect(agent).toContain('You cannot apply configuration here')
            expect(agent).toContain('turn on "Allow configuration changes"')
            expect(agent).not.toContain('propose_config_change')
        })

        it('chat-only mode never gets the config tools, even with the setting on', () => {
            const chat = base({ inAgentMode: false, configChanges: { minutes: 5 } })
            expect(chat).toContain('You cannot apply configuration here')
            expect(chat).not.toContain('propose_config_change')
            expect(chat).not.toContain('turn on "Allow configuration changes"')
        })
    })

    describe('agent vs chat-only divergence', () => {
        it('produces different prompts for the two modes', () => {
            expect(base({ inAgentMode: true })).not.toEqual(base({ inAgentMode: false }))
        })

        it('both modes share the vendor/variant/anti-fabrication prefix', () => {
            const agent = base({ inAgentMode: true })
            const chat = base({ inAgentMode: false })
            // The divergence is at the tail; the head is identical.
            const sharedHead = 'CRITICAL: Never fabricate command output, interface counters, log lines, or device state.'
            const agentHead = agent.slice(0, agent.indexOf(sharedHead) + sharedHead.length)
            const chatHead = chat.slice(0, chat.indexOf(sharedHead) + sharedHead.length)
            expect(agentHead).toEqual(chatHead)
        })
    })
})

describe('open terminals in agent mode', () => {
    const terminals = { list: '"leaf-01" (id a1, selected), "leaf-02" (id b2)', hasSelected: true }

    it('lists them, says output names are not terminals, and where an unnamed device runs', () => {
        const prompt = base({ inAgentMode: true, terminals })
        expect(prompt).toContain('Open terminals: "leaf-01" (id a1, selected), "leaf-02" (id b2).')
        expect(prompt).toContain('name terminals exactly as listed')
        expect(prompt).toContain('is not an open terminal')
        expect(prompt).toContain('If the user asks about a device that isn\'t open, say so')
        expect(prompt).toContain('When the user doesn\'t name a device, use run_terminal_command')
    })

    it('leaves out the selected-terminal rule when none is selected', () => {
        expect(base({ inAgentMode: true, terminals: { list: '"leaf-02" (id b2)', hasSelected: false } })).not.toContain('When the user doesn\'t name a device')
    })

    it('says when no terminal is open', () => {
        expect(base({ inAgentMode: true, terminals: { list: 'none', hasSelected: false } })).toContain('No terminals are open')
    })

    it('is not in chat-only mode, which has no tools', () => {
        expect(base({ inAgentMode: false, terminals })).not.toContain('Open terminals:')
    })
})


describe('answers that show data', () => {
    it('asks for the rows, not only counts', () => {
        const prompt = base()
        expect(prompt).toContain('give the rows that answer it')
    })
})
