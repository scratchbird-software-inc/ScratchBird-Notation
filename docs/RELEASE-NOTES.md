# Release notes

One part for each release. Versions are `primary.release.patch`: the first patch of `1.0.0` is `1.0.1`. Every package has the version of the root `package.json`. The file formats have their own versions; [what is stable](../standard/README.md#what-is-stable) lists them all.

## 1.0.0 — not released yet

The version number is set so that the release can be prepared and tested. Nothing has been published under it, and the project owner decides when it is released. [The status report](https://scratchbird-software-inc.github.io/ScratchBird-Notation/status/releases.html) shows which conditions are met.

**What it will hold**

- The SBN language (`sbnd_v1.00`), notes files (`sbnn_v1.00`) and animation files (`sbna_v1.00`).
- <!--count:profiles-->249<!--/count--> diagram types, each with its contract.
- The reference viewer, designer, verifier and converter. They run in the browser and work without a network.
- The conformance set: <!--count:cases-->2,895<!--/count--> cases for programs that draw SBN themselves.
- The 13 reference implementation libraries.

**What to know**

- Files and programs made for the retired 0.8 version do not work with it, and there is no converter for them.
- All translations are machine-made drafts. Nobody who speaks the language has reviewed them yet.
- The known defects and limits are in [the list of issues](https://scratchbird-software-inc.github.io/ScratchBird-Notation/status/issues.html).

The detailed list of changes is in the [changelog](../CHANGELOG.md).
