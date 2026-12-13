# Product-level capability analysis

The purpose of this analysis is to expose what an initial product or bounded
Product Change promise requires and how that should affect product choices.
For a Product Change, read its declared root baseline and analyze only the delta
and material baseline interactions. Detailed design belongs to a later flow.

## Keep the abstraction boundary

A capability states what the product must be able to do or guarantee. An implementation choice states how a team will build it.

Product-level examples:

- interpret text or images with measurable usefulness;
- preserve durable, user-linked context across sessions;
- retrieve relevant prior information with bounded errors;
- evaluate changing AI behavior against representative scenarios;
- integrate with an external system under its permissions and limits;
- let users inspect, correct, export, or delete their data;
- detect and recover from a failure users can experience.

Implementation-detail examples that do not belong here:

- selecting a language, framework, database, provider, SDK, model, queue, or hosting platform;
- defining services, tables, APIs, classes, infrastructure, or deployment topology.

When unsure, phrase the finding in terms of a user-visible outcome, an operating constraint, or a quality that must be measurable.

## Stay proportional to the product decision

Start from the capability most likely to change the product promise or learning. Analyze adjacent capabilities only when they are genuine dependencies. Do not automatically expand into identity, security, privacy, accessibility, compliance, observability, scale, or operations inventories; include one only when its consequence is material for this product and prototype.

A capability brief is complete when the Product Lead knows whether the smallest product should remain, simplify, pivot, or carry a consequential feasibility uncertainty. It is not complete because every engineering concern has a row.

## Simplification options

Look for a lower-cost way to learn without invalidating the product question or observable signal:

- narrow the input type, segment, geography, frequency, or supported workflow;
- begin with assisted or manual operation;
- make a non-critical capability asynchronous;
- show uncertainty and allow correction instead of promising perfect automation;
- defer personalization until repeated use is demonstrated;
- reduce retained data or shorten retention;
- validate quality with representative cases before building scale.

Manual operation is a learning method, not permission to conceal the experience or ignore privacy and safety.

## Feasibility and uncertainty

Analyze only dimensions material to the promise:

- availability and legitimacy of required data;
- achievable quality and how users recover from errors;
- latency and reliability at the moment of need;
- privacy, safety, security, accessibility, and regulatory constraints;
- integration dependence and changing external interfaces;
- variable cost, human-operations burden, and scale sensitivity;
- measurement and evaluation needed to know whether the capability works.

Surface a consequential uncertainty only when it could reverse a product decision. State the question, observable signal, and how meaningfully different outcomes change the product. This is not a stop signal: ordinary learning belongs inside the smallest responsible vertical slice. Do not invent sample sizes, numeric thresholds, scenario counts, or a complete evaluation program without a defensible basis. Do not prescribe the later implementation.

When the question comes from a root or evolution Product Progression, do not
turn a capability proof, benchmark, spike, research task, or POC into a Product
phase. Every mapped phase must still end in a cumulative behavior the owner can
use and exercise against its baseline. State what must be observable at the
product-capability level and leave the technical method for learning it inside
Development of the explicitly targeted phase. One task targets one phase;
parallel Progressions remain separate. A phase state or lifecycle value is
routing context, not feasibility or delivery evidence, and partially written
code is not a Product artifact to reconstruct here. If the finding makes the
intended product or delta impossible, unsafe, unlawful, or materially
different, return that contradiction to Product Prototype or Product Change
reasoning as applicable. Never mistake bounded technical success for evidence
of demand, usability, operational readiness, or product value.

## Lock-in map

Map only lock-in that can change the product economics, promise, trust, accumulated user value, or reversibility. Treat it as a product consequence, not merely a vendor label:

- **data gravity:** accumulated user data, annotations, embeddings, evaluation sets, or history that is hard to export or reinterpret;
- **behavior dependence:** a product promise tuned to opaque or provider-specific behavior;
- **integration dependence:** workflows coupled to permissions, schemas, rate limits, or policies outside the product's control;
- **operational dependence:** specialized manual processes or expertise that become expensive to replace;
- **commercial dependence:** economics that work only under a temporary price or access assumption.

Describe reversibility conceptually: portable source data, replaceable capability boundaries, representative evaluation assets, graceful degradation, user export, or a narrower promise. Do not turn those concepts into architecture.
