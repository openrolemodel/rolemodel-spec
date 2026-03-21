# rolemodel-spec

**rolemodel** is a portable, self-contained, system-agnostic format for representing playable characters in tabletop roleplaying games (TTRPGs).

It is designed to describe a character in a structured, machine-readable way that can be stored, shared, interpreted, and extended across different game systems without requiring external rules, class, or item references to understand the character record.

At its core, a rolemodel document represents:

> **character data + optional history + system context**

This keeps the format useful for straightforward character storage while leaving room for richer timelines, derived values, and system-specific interpretation.

## Overview

A rolemodel document is a structured record of a playable character.

For v1, the format is centered on stable character representation:

- identity and descriptive metadata
- character definition
- current state
- system metadata

It may also include:

- event history
- system-specific extensions
- computed or interpreted values

The format is intended to support portability and interoperability first. A rolemodel document should contain the data needed to understand the represented character on its own, even when system-specific concepts such as classes, items, or abilities are involved. It does not require every character to carry a full event timeline, and it does not assume that all state must be derived from events.

## Goals

- **Portable**
  Provide a clean JSON-based format for storage, exchange, and tooling.

- **Self-contained**
  Ensure a character record carries the rules-relevant details it depends on, so consumers do not need to resolve external references for classes, items, abilities, or similar core data.

- **System-agnostic**
  Support characters from multiple TTRPG systems without binding the core model to a single ruleset.

- **Machine-readable**
  Make character data easy to inspect, validate, transform, and analyse.

- **Extensible**
  Allow system-specific fields, interpretations, and adapters without breaking the core format.

- **Mechanically expressive**
  Support derived values and rule-aware interpretation where a system adapter or consumer provides that logic.

- **History-capable**
  Support optional event timelines for audit, replay, or narrative/mechanical history.

## Non-Goals

rolemodel is not:

- a game engine
- a virtual tabletop format
- a UI or presentation schema
- a canonical rules execution model
- a requirement that all character state be event-sourced

## Core Concepts

### Character Definition

The relatively stable data that describes what a character is and what they are capable of.

Examples include:

- ancestry, class, archetype, or playbook
- stats and attributes
- skills and proficiencies
- features, abilities, or traits
- baseline equipment or loadout

### Current State

The mutable data that describes the character right now.

Examples include:

- health, wounds, stress, or hit points
- temporary conditions and effects
- consumable resources
- inventory status
- active equipment

Current state is a first-class part of the model. It may be stored directly, and some systems may also choose to derive parts of it from history.

### Event History

An optional chronological record of things that have happened to the character.

Examples include:

- `damage.taken`
- `healing.received`
- `rest.safe`
- `encounter.start`
- `item.used`
- `level.up`

Events can capture mechanical changes, narrative developments, or both. They are supported as first-class history, but they are not required for every rolemodel document.

### System Context

Every rolemodel document should identify the game system it belongs to so that consumers can interpret the data appropriately.

```json
{
  "system": {
    "name": "Nimble",
    "version": "1.0"
  }
}
```

System context provides metadata for interpretation. It does not imply that rolemodel itself defines or executes that system's rules.

## What v1 Is Optimizing For

The first version of rolemodel is optimizing for:

- stable character representation
- self-contained character documents
- clear JSON interchange
- extensibility points for system-specific needs
- compatibility with future adapters, validators, and interpreters

In practical terms, that means v1 should make it easy to represent a character reliably before it tries to standardize advanced execution semantics.

## What This README Is Not

This README defines the direction of the project, not the full specification.

It is not:

- the canonical schema
- a complete event model
- a derived-stat execution spec
- a contract for rules evaluation

Those details can be defined later as the format and its supporting tooling become clearer.
