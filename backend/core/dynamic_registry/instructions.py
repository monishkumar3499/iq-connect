"""
What Claude is told when it connects (the MCP `initialize` instructions), per connection.

Each connection has three texts a person may customise -- the system prompt, the tool
instructions and the guardrails -- and starts from the IQ Connect defaults below. A fourth
block, MANDATORY_GUARDRAILS, is always appended and cannot be edited or removed.

None of this text enforces anything: read-only SQL, the connection scope, the DAX guard,
the limits and the audit are enforced in code (core/security/policy.py, the pipeline) on
every call, whatever these texts say. Customising them can only change how Claude works,
never what it is allowed to do.
"""

from __future__ import annotations

MAX_TEXT = 8000

DEFAULT_SYSTEM_PROMPT = """\
IQ Connect queries the person's own data connection (Microsoft Fabric, Databricks or
Snowflake, and optionally a Fabric semantic model), read-only and limited to the scope
they chose. Answer from the data: say which tables or measures an answer came from, and
say plainly when the data cannot answer a question."""

DEFAULT_TOOL_INSTRUCTIONS = """\
Start with list_connections: it gives each connection's name, SQL dialect, scope and the
person's own notes for it -- follow those notes. Then call data_map once for the whole
structure (tables, keys, joins, modelling pattern), profile_tables on the tables you will
aggregate (grain, fan-out, NULL keys), and run_query in that connection's dialect -- batch
related statements in one call. A long Databricks or Snowflake query may come back still
running with a query id: fetch it with get_query_result. With a semantic model, read its
measures with semantic_model_map and prefer published measures (query_semantic_model) for
business figures; reconcile warehouse results against them when both are available."""

DEFAULT_GUARDRAILS = """\
Never guess numbers: if a query fails or returns nothing, say so and show what you tried.
Keep personal data out of answers unless the question needs it, and prefer aggregates.
Do not try to work around a refused query; explain the refusal to the person instead."""

MANDATORY_GUARDRAILS = """\
Mandatory IQ Connect rules (enforced by the server; they cannot be changed): this
connection is read-only -- only SELECT queries (and EVALUATE DAX on semantic models) run,
anything else is refused with the reason. Queries reach only the warehouse, catalog and
schemas chosen for this connection. Results are capped in rows and size, and every call is
audited."""


def compose(system_prompt: str, tool_instructions: str, guardrails: str) -> str:
    """The instructions Claude receives: the three texts, then the fixed rules."""
    parts = [system_prompt.strip(), tool_instructions.strip(),
             ("Guardrails:\n" + guardrails.strip()) if guardrails.strip() else "",
             MANDATORY_GUARDRAILS]
    return "\n\n".join(part for part in parts if part)


DEFAULT_INSTRUCTIONS = compose(DEFAULT_SYSTEM_PROMPT, DEFAULT_TOOL_INSTRUCTIONS,
                               DEFAULT_GUARDRAILS)


def defaults() -> dict[str, str]:
    return {"systemPrompt": DEFAULT_SYSTEM_PROMPT, "toolInstructions": DEFAULT_TOOL_INSTRUCTIONS,
            "guardrails": DEFAULT_GUARDRAILS, "mandatory": MANDATORY_GUARDRAILS}
