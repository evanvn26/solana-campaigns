"use client";

import { useRef } from "react";

import type { DemoEngine } from "@/lib/demo/engine";
import { DEMO_STEPS, type DemoStep, type StepOutcome } from "@/lib/demo/script";
import { termName } from "@/lib/unchased/format";
import type { CampaignView, RoleName } from "@/lib/unchased/types";

import { Funnel, Track } from "./Diagrams";
import { Button, Panel, Tag } from "./ui";

const ROLE_LABEL: Record<RoleName, string> = { brand: "Brand", creator: "Creator", arbiter: "Arbiter" };

/**
 * The walkthrough: the whole flow as one diagram, with a button that performs the next step.
 * Steps are detected from state, so doing one by hand in the interface advances it too.
 */
export function DemoGuide({
  engine,
  onRan,
  onSkip,
  onReset,
}: {
  engine: DemoEngine;
  onRan: (step: DemoStep, outcome: StepOutcome) => void;
  onSkip: (seconds: number) => void;
  onReset: () => void;
}) {
  const flags = useRef(new Set<string>());
  const firstOpen = DEMO_STEPS.findIndex((step) => !step.done(engine, flags.current));
  const current = firstOpen === -1 ? DEMO_STEPS.length : firstOpen;
  const step = DEMO_STEPS[current];

  return (
    <section className="rounded-2xl border border-line bg-surface">
      <div className="overflow-x-auto px-4 pt-5">
        <Track
          stacked
          steps={DEMO_STEPS.map((item, index) => ({
            label: item.label,
            state: index < current ? "done" : index === current ? "current" : "todo",
            mark: index < current ? undefined : index + 1,
          }))}
        />
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line px-6 py-3">
        <div className="flex min-h-9 min-w-0 items-center gap-3">
          {step ? (
            <>
              <Tag>{step.who ?? ROLE_LABEL[step.role]}</Tag>
              <span>{step.hint}</span>
            </>
          ) : (
            <span className="font-medium">Walkthrough complete</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="quiet"
            size="sm"
            onClick={() => {
              flags.current.clear();
              onReset();
            }}
          >
            Start over
          </Button>
          <Button variant="quiet" size="sm" onClick={() => onSkip(60)}>
            Skip 1 minute
          </Button>
          {step && (
            <Button variant="primary" size="sm" onClick={() => onRan(step, step.run(engine, flags.current))}>
              Run this step
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Tracked conversions, simulated. In the live app a visitor follows the link and the brand's
 * server reports each conversion; here two buttons stand in for the visitor and that server.
 */
export function DemoTrackedLinks({
  engine,
  campaign,
  onChange,
}: {
  engine: DemoEngine;
  campaign: CampaignView;
  onChange: () => void;
}) {
  const terms = campaign.terms.filter((term) => term.kind.type === "perUnit");
  if (terms.length === 0) return null;
  const then = (run: () => void) => () => {
    run();
    onChange();
  };

  return (
    <Panel title="Tracked conversions">
      <div className="space-y-6">
        {terms.map((term) => {
          const link = engine.link(campaign.address, term.index);
          const unit = term.unit || "conversions";
          if (!link) {
            return (
              <div key={term.index} className="flex items-center justify-between gap-4">
                <span className="font-medium">{termName(term)}</span>
                <Button size="sm" variant="primary" onClick={then(() => engine.createLink(campaign.address, term.index))}>
                  Create tracked link
                </Button>
              </div>
            );
          }
          const lastId = link.eventIds.at(-1);
          return (
            <div key={term.index}>
              <div className="flex items-center justify-between gap-4">
                <span className="font-medium">{termName(term)}</span>
                <code className="rounded-md bg-raised px-2 py-1 font-mono text-xs text-sub">/r/{link.code}</code>
              </div>
              <div className="mt-3">
                <Funnel
                  stages={[
                    { value: link.clicks, label: "Clicks", by: "counted here" },
                    { value: link.eventIds.length, label: unit[0].toUpperCase() + unit.slice(1), by: "from the brand" },
                    { value: link.claimed, label: "Claimed", by: "filed for you" },
                  ]}
                />
              </div>
              {link.last && (
                <div className="mt-3">
                  <Tag tone={link.last.tone}>{link.last.text}</Tag>
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" onClick={then(() => engine.click(campaign.address, term.index))}>
                  Visitor clicks
                </Button>
                <Button size="sm" onClick={then(() => engine.postback(campaign.address, term.index, `evt-${Date.now()}`))}>
                  Brand reports one
                </Button>
                {lastId && (
                  <Button size="sm" onClick={then(() => engine.postback(campaign.address, term.index, lastId))}>
                    Resend last report
                  </Button>
                )}
                {link.eventIds.length > link.claimed && (
                  <Button size="sm" onClick={then(() => engine.fileFromLink(campaign.address, term.index))}>
                    File claim now
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}
