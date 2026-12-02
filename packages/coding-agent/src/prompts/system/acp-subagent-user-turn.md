<system-notice>
Record only: the user messaged your subagent `{{agentId}}` directly{% if steered %} while it was working{% endif %}; you were not woken, and the user already sees its reply.
User: {{request}}
{% if reply %}`{{agentId}}` replied: {{reply}}{% else %}`{{agentId}}` stopped without a reply ({{stopReason}}).{% endif %}
Transcript: history://{{agentId}}
Act on this only when it bears on your work or the user's next message refers to it.
</system-notice>
