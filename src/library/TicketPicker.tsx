import { Check, Inbox, Plus, Ticket } from "lucide-react";
import { forwardRef, useId, useState } from "react";
import { fold } from "../lib/fold";
import { sanitizeTicket } from "../lib/ticket";
import type { TicketInfo } from "../types";

interface Option {
  key: string;
  kind: "create" | "ticket" | "inbox";
  /** The ticket to capture into; null is the Inbox. */
  name: string | null;
  label: string;
}

interface Props {
  /** Where new captures go now; null is the Inbox. */
  active: string | null;
  /** Most recently used first. */
  tickets: TicketInfo[];
  onPick(ticket: string | null): void;
  /** A ticket typed that does not exist yet: create it and capture into it. */
  onCreate(name: string): void;
}

/**
 * Where new captures go. One field: type a ticket and press Enter (it is created if new), or type part
 * of one to find it. Picking is one step, and the field always shows the current destination.
 */
export const TicketPicker = forwardRef<HTMLInputElement, Props>(function TicketPicker(
  { active, tickets, onPick, onCreate },
  ref,
) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const listId = useId();

  const typed = query.trim();
  const clean = sanitizeTicket(typed);
  const q = fold(typed);
  const exact = tickets.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  const matches: Option[] = tickets
    .filter((t) => !q || fold(t.name).includes(q))
    .map((t) => ({ key: `t:${t.name}`, kind: "ticket" as const, name: t.name, label: t.name }));
  const create: Option[] = clean && !exact ? [{ key: "create", kind: "create", name: clean, label: clean }] : [];
  const inbox: Option[] = !q || fold("inbox").includes(q) ? [{ key: "inbox", kind: "inbox", name: null, label: "Inbox" }] : [];
  // Part of an existing ticket ("1250" for AX-1250) or of "Inbox" picks that on Enter; a new ticket
  // comes first only when nothing else matches, so a half-typed name never creates a stray ticket.
  const options: Option[] = [...matches, ...inbox, ...create];
  const current = Math.min(highlight, options.length - 1);

  const close = (input: HTMLInputElement) => {
    setOpen(false);
    setQuery("");
    input.blur();
  };

  const choose = (o: Option, input: HTMLInputElement) => {
    if (o.kind === "create" && o.name) onCreate(o.name);
    else onPick(o.name);
    close(input);
  };

  return (
    <div className="ticket-picker">
      <input
        ref={ref}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && current >= 0 ? `${listId}-${current}` : undefined}
        aria-label="New captures go to"
        className={active ? "has-ticket" : "is-inbox"}
        value={open ? query : (active ?? "Inbox")}
        placeholder={active ?? "Inbox"}
        spellCheck={false}
        onFocus={() => {
          setOpen(true);
          setQuery("");
          setHighlight(0);
        }}
        onBlur={() => {
          setOpen(false);
          setQuery("");
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setHighlight(0);
        }}
        onKeyDown={(e) => {
          const input = e.currentTarget;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setHighlight((h) => (Math.min(h, options.length - 1) + step + options.length) % Math.max(1, options.length));
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (options[current]) choose(options[current], input);
          } else if (e.key === "Escape") {
            e.preventDefault();
            close(input);
          }
        }}
      />
      {open && (
        <ul className="ticket-options" id={listId} role="listbox">
          {options.length === 0 && <li className="ticket-empty">Nothing matches</li>}
          {options.map((o, i) => {
            const isActive = o.kind !== "create" && o.name === active;
            const Icon = o.kind === "create" ? Plus : o.kind === "inbox" ? Inbox : Ticket;
            return (
              <li
                key={o.key}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                className={i === current ? "ticket-option highlighted" : "ticket-option"}
                // Keep the focus in the field so the click lands before the list closes.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setHighlight(i)}
                onClick={(e) => choose(o, e.currentTarget.closest(".ticket-picker")!.querySelector("input")!)}
              >
                <Icon size={14} />
                <span className="ticket-option-label">
                  {o.kind === "create" ? (
                    <>
                      New ticket <b>{o.label}</b>
                    </>
                  ) : (
                    o.label
                  )}
                </span>
                {isActive && <Check size={14} className="ticket-option-check" aria-label="current" />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});
