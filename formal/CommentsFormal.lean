import Projection
import ParamRepair
/-
  CommentsFormal.lean

  Formal verification of `smithers-comments` core safety and parser invariants:
    1. `@ref` path normalization, splitting, and repository-root confinement
       (modeling `FsSafe.posix`, `FsSafe.safeRelative`, `DocTags.splitPathRef`,
       and `Repository.collectMissingRefPaths` — proving no parent-directory traversal
       `..`, no POSIX `/...` or Windows `[A-Za-z]:` OS-absolute escape, and no NUL/CR/LF
       control-byte injection can escape the repository root).
    2. String-aware balanced JSON object scanning termination and soundness
       (modeling `Agent.scanBalancedJsonObjects` in `src/Agent.ts` — proving
       well-founded total termination for every finite input and any JSON validator
       oracle, brace/string state-machine soundness, escaped-quote/backslash immunity,
       strict non-overlapping span ordering, and linear span count bound).

  Zero `sorry`, zero custom axioms.
-/

namespace CommentsFormal

/-! ## 1. `@ref` Path Normalization, Splitting & Root Confinement -/

def replaceBackslashes (cs : List Char) : List Char :=
  cs.map fun c => if c == '\\' then '/' else c

/-- Strips repeated leading `./` prefixes, matching `/^(?:\.\/)+/`. -/
def stripLeadingDotSlash : List Char → List Char
  | '.' :: '/' :: rest => stripLeadingDotSlash rest
  | cs => cs

def dropLeadingSlashes : List Char → List Char
  | '/' :: rest => dropLeadingSlashes rest
  | cs => cs

/-- Strips trailing `/` characters, matching `/\/+$/`. -/
def stripTrailingSlashes (cs : List Char) : List Char :=
  (dropLeadingSlashes cs.reverse).reverse

/-- Exact formal model of `FsSafe.posix` in `src/internal/FsSafe.ts`. -/
def posixNormalize (p : List Char) : List Char :=
  stripTrailingSlashes (stripLeadingDotSlash (replaceBackslashes p))

def isAsciiLetter (c : Char) : Bool :=
  ('A' ≤ c && c ≤ 'Z') || ('a' ≤ c && c ≤ 'z')

def hasDrivePrefix : List Char → Bool
  | c :: ':' :: _ => isAsciiLetter c
  | _ => false

def isOsAbsolute (p : List Char) : Bool :=
  (p.head? == some '/') || hasDrivePrefix p

def isControlByte (c : Char) : Bool :=
  c == '\x00' || c == '\r' || c == '\n'

/-- Faithful model of JS `String.prototype.split("/")`. -/
def splitSlash : List Char → List (List Char)
  | [] => [[]]
  | c :: cs =>
    if c == '/' then
      [] :: splitSlash cs
    else
      match splitSlash cs with
      | [] => [[c]]
      | seg :: rest => (c :: seg) :: rest

/-- Exact formal model of `FsSafe.safeRelative` in `src/internal/FsSafe.ts`. -/
def safeRelative (p : List Char) : Bool :=
  let norm := posixNormalize p
  (0 < norm.length) &&
  (norm != ['.']) &&
  !isOsAbsolute norm &&
  !(splitSlash norm).any (fun seg => seg == ['.', '.']) &&
  norm.all (fun c => !isControlByte c)

/-- Exact formal model of `DocTags.splitPathRef` in `src/internal/DocTags.ts`. -/
def splitPathRef : List Char → List Char × Option (List Char)
  | [] => ([], none)
  | c :: cs =>
    if c == '#' then ([], some cs)
    else
      let res := splitPathRef cs
      (c :: res.1, res.2)

theorem splitPathRef_no_hash : ∀ (t : List Char), '#' ∉ (splitPathRef t).1
  | [] => by simp [splitPathRef]
  | c :: cs => by
    unfold splitPathRef
    by_cases hc : (c == '#') = true
    · simp [hc]
    · simp only [hc, Bool.false_eq_true, ↓reduceIte, List.mem_cons, not_or]
      exact ⟨fun h => hc (beq_iff_eq.mpr h.symm), splitPathRef_no_hash cs⟩

theorem splitPathRef_reconstruct : ∀ (t : List Char),
    match splitPathRef t with
    | (p, some sym) => t = p ++ '#' :: sym
    | (p, none) => t = p
  | [] => rfl
  | c :: cs => by
    unfold splitPathRef
    by_cases hc : (c == '#') = true
    · have hceq : c = '#' := beq_iff_eq.mp hc
      subst hceq
      simp
    · simp only [hc, Bool.false_eq_true, ↓reduceIte]
      have ih := splitPathRef_reconstruct cs
      cases hsp : splitPathRef cs with
      | mk p opt =>
        rw [hsp] at ih
        cases opt with
        | none => simpa using congrArg (List.cons c) ih
        | some sym => simpa using congrArg (List.cons c) ih

/-- Canonical POSIX path segment resolution stack starting from an absolute root stack `base`. -/
def resolveSegments (base : List (List Char)) : List (List Char) → List (List Char)
  | [] => base
  | seg :: rest =>
    if seg == [] || seg == ['.'] then
      resolveSegments base rest
    else if seg == ['.', '.'] then
      resolveSegments base.dropLast rest
    else
      resolveSegments (base ++ [seg]) rest

private theorem resolveSegments_prefix_of_no_dotdot :
    ∀ (segs base : List (List Char)),
      (∀ seg ∈ segs, seg ≠ ['.', '.']) →
      ∃ suffix, resolveSegments base segs = base ++ suffix
  | [], base, _ => ⟨[], by simp [resolveSegments]⟩
  | seg :: rest, base, hno => by
    have hseg : seg ≠ ['.', '.'] := hno seg List.mem_cons_self
    have hrest : ∀ s ∈ rest, s ≠ ['.', '.'] := fun s hs => hno s (List.mem_cons_of_mem _ hs)
    unfold resolveSegments
    by_cases hskip : (seg == [] || seg == ['.']) = true
    · simp only [hskip, ↓reduceIte]
      exact resolveSegments_prefix_of_no_dotdot rest base hrest
    · have hndd : (seg == ['.', '.']) = false := beq_false_of_ne hseg
      simp only [hskip, Bool.false_eq_true, ↓reduceIte, hndd]
      obtain ⟨suf, hsuf⟩ := resolveSegments_prefix_of_no_dotdot rest (base ++ [seg]) hrest
      exact ⟨seg :: suf, by simpa [List.append_assoc] using hsuf⟩

theorem safeRelative_properties {p : List Char} (h : safeRelative p = true) :
    let norm := posixNormalize p
    0 < norm.length ∧
    norm ≠ ['.'] ∧
    norm.head? ≠ some '/' ∧
    hasDrivePrefix norm = false ∧
    (∀ seg ∈ splitSlash norm, seg ≠ ['.', '.']) ∧
    (∀ c ∈ norm, c ≠ '\x00' ∧ c ≠ '\r' ∧ c ≠ '\n') := by
  unfold safeRelative at h
  simp only [Bool.and_eq_true, decide_eq_true_eq, bne_iff_ne, Bool.not_eq_true'] at h
  have hlen := h.1.1.1.1
  have hndot := h.1.1.1.2
  have hnos := h.1.1.2
  have hnodotdot := h.1.2
  have hnoctrl := h.2
  unfold isOsAbsolute at hnos
  simp only [Bool.or_eq_false_iff, beq_eq_false_iff_ne] at hnos
  refine ⟨hlen, hndot, hnos.1, hnos.2, ?_, ?_⟩
  · intro seg hseg heq
    have hany : (splitSlash (posixNormalize p)).any (fun s => s == ['.', '.']) = true :=
      List.any_eq_true.mpr ⟨seg, hseg, beq_iff_eq.mpr heq⟩
    rw [hany] at hnodotdot
    cases hnodotdot
  · intro c hc
    have hctrl : isControlByte c = false := by
      have h1 := List.all_eq_true.mp hnoctrl c hc
      simpa using h1
    unfold isControlByte at hctrl
    simp only [Bool.or_eq_false_iff, beq_eq_false_iff_ne] at hctrl
    exact ⟨hctrl.1.1, hctrl.1.2, hctrl.2⟩

/-- Core confinement theorem: resolving any `safeRelative` path against any repository root
    remains strictly inside `root` (its resolved segment stack has `root` as a prefix). -/
theorem safeRelative_confined_under_root {p : List Char} (root : List (List Char))
    (h : safeRelative p = true) :
    ∃ suffix, resolveSegments root (splitSlash (posixNormalize p)) = root ++ suffix := by
  have ⟨_, _, _, _, hnodotdot, _⟩ := safeRelative_properties h
  exact resolveSegments_prefix_of_no_dotdot (splitSlash (posixNormalize p)) root hnodotdot

/-- Exact model of `@ref` path admission in `Repository.collectMissingRefPaths`:
    1. Reject raw OS-absolute targets (`/...` or `[A-Za-z]:...`).
    2. Compute normalized relative path from `root` and require `safeRelative`. -/
def admitRefTarget (rawTarget : List Char) (resolvedRel : List Char) : Bool :=
  !isOsAbsolute rawTarget && !isOsAbsolute (replaceBackslashes rawTarget) && safeRelative resolvedRel

/-- Any admitted `@ref` target is neither OS-absolute nor escaping the repository root. -/
theorem admitRefTarget_confined {rawTarget resolvedRel : List Char} (root : List (List Char))
    (h : admitRefTarget rawTarget resolvedRel = true) :
    rawTarget.head? ≠ some '/' ∧
    hasDrivePrefix rawTarget = false ∧
    (∃ suffix, resolveSegments root (splitSlash (posixNormalize resolvedRel)) = root ++ suffix) := by
  unfold admitRefTarget at h
  simp only [Bool.and_eq_true, Bool.not_eq_true'] at h
  have hraw := h.1.1
  unfold isOsAbsolute at hraw
  simp only [Bool.or_eq_false_iff, beq_eq_false_iff_ne] at hraw
  exact ⟨hraw.1, hraw.2, safeRelative_confined_under_root root h.2⟩

/-! ## 2. Balanced JSON String-Aware Scanning: Termination & Soundness -/

/-- Exact scanner state of `scanBalancedJsonObjects` in `src/Agent.ts` lines 306-325. -/
structure ScanState where
  depth : Nat
  inString : Bool
  escaped : Bool
  deriving DecidableEq, Repr

def ScanState.init : ScanState :=
  { depth := 0, inString := false, escaped := false }

def stepScan (st : ScanState) (c : Char) : ScanState :=
  if st.inString then
    if st.escaped then { st with escaped := false }
    else if c == '\\' then { st with escaped := true }
    else if c == '"' then { st with inString := false }
    else st
  else if c == '"' then { st with inString := true }
  else if c == '{' then { st with depth := st.depth + 1 }
  else if c == '}' then { st with depth := st.depth - 1 }
  else st

def runScan (st : ScanState) : List Char → ScanState
  | [] => st
  | c :: cs => runScan (stepScan st c) cs

theorem runScan_append (st : ScanState) (a b : List Char) :
    runScan st (a ++ b) = runScan (runScan st a) b := by
  induction a generalizing st with
  | nil => rfl
  | cons c cs ih => exact ih (stepScan st c)

/-- String opacity: inside a JSON string literal, no character (including `{` and `}`)
    can ever modify the brace nesting depth. -/
theorem stepScan_inString_preserves_depth (st : ScanState) (c : Char)
    (hs : st.inString = true) :
    (stepScan st c).depth = st.depth := by
  unfold stepScan
  simp only [hs, ↓reduceIte]
  split
  · rfl
  · split
    · rfl
    · split <;> rfl

/-- Escaped-character immunity: an escaped quote `\"` inside a string never exits `inString`. -/
theorem stepScan_escaped_stays_inString (st : ScanState) (c : Char)
    (hs : st.inString = true) (he : st.escaped = true) :
    stepScan st c = { st with escaped := false } := by
  simp [stepScan, hs, he]

/-- Double-backslash escape cancellation: `\\"` inside a string leaves `inString = false`. -/
theorem runScan_double_backslash_quote (d : Nat) :
    runScan { depth := d, inString := true, escaped := false } ['\\', '\\', '"'] =
      { depth := d, inString := false, escaped := false } := by
  simp [runScan, stepScan]

/-- Inner loop of `scanBalancedJsonObjects` (lines 310-336 of `src/Agent.ts`).
    Given current state `st`, current index `pos`, and remaining characters `rest`,
    returns `some (j + 1)` for the first `}` outside a string that returns `depth` to 0. -/
def findCloseAux (st : ScanState) (pos : Nat) : List Char → Option Nat
  | [] => none
  | c :: cs =>
    let st' := stepScan st c
    if !st.inString && c == '}' && st'.depth == 0 then
      some (pos + 1)
    else
      findCloseAux st' (pos + 1) cs

/-- Finds the exclusive end index `endPos` of the balanced JSON object starting at `start`
    when `cs[start]? = some '{'`. -/
def findClose (cs : List Char) (start : Nat) : Option Nat :=
  match cs.drop start with
  | '{' :: rest => findCloseAux { depth := 1, inString := false, escaped := false } (start + 1) rest
  | _ => none

theorem findCloseAux_bounds : ∀ (rest : List Char) (st : ScanState) (pos endPos : Nat),
    findCloseAux st pos rest = some endPos →
    pos < endPos ∧ endPos ≤ pos + rest.length
  | [], _, _, _, h => by simp [findCloseAux] at h
  | c :: cs, st, pos, endPos, h => by
    unfold findCloseAux at h
    dsimp only at h
    split at h
    · injection h with heq
      subst heq
      simp
    · have ⟨h1, h2⟩ := findCloseAux_bounds cs (stepScan st c) (pos + 1) endPos h
      simp; omega

def ScanState.wellFormed (st : ScanState) : Prop :=
  (st.inString = false → st.escaped = false) ∧ st.depth ≥ 1

theorem stepScan_preserves_not_inString_escaped (st : ScanState) (c : Char)
    (hwf : st.inString = false → st.escaped = false) :
    (stepScan st c).inString = false → (stepScan st c).escaped = false := by
  unfold stepScan
  by_cases hs : st.inString = true
  · simp only [hs, ↓reduceIte]
    by_cases he : st.escaped = true
    · simp [he]
    · simp only [he, Bool.false_eq_true, ↓reduceIte]
      by_cases hbs : (c == '\\') = true
      · simp [hbs]
      · simp only [hbs, Bool.false_eq_true, ↓reduceIte]
        by_cases hq : (c == '"') = true
        · simp [hq]
        · simp [hq, hs]
  · have hsf : st.inString = false := Bool.eq_false_iff.mpr hs
    have hef : st.escaped = false := hwf hsf
    simp only [hsf, Bool.false_eq_true, ↓reduceIte]
    by_cases hq : (c == '"') = true
    · simp [hq]
    · simp only [hq, Bool.false_eq_true, ↓reduceIte]
      by_cases hlb : (c == '{') = true
      · simp [hlb, hef]
      · simp only [hlb, Bool.false_eq_true, ↓reduceIte]
        by_cases hrb : (c == '}') = true
        · simp [hrb, hef]
        · simp [hrb, hef]

theorem stepScan_depth_pos_unless_close (st : ScanState) (c : Char)
    (hd : st.depth ≥ 1)
    (hnotclose : (!st.inString && c == '}' && (stepScan st c).depth == 0) = false) :
    (stepScan st c).depth ≥ 1 := by
  by_cases hs : st.inString = true
  · rw [stepScan_inString_preserves_depth st c hs]; exact hd
  · have hsf : st.inString = false := Bool.eq_false_iff.mpr hs
    unfold stepScan at hnotclose ⊢
    simp only [hsf, Bool.false_eq_true, ↓reduceIte] at hnotclose ⊢
    by_cases hq : (c == '"') = true
    · simp [hq]; exact hd
    · simp only [hq, Bool.false_eq_true, ↓reduceIte] at hnotclose ⊢
      by_cases hlb : (c == '{') = true
      · simp [hlb]
      · simp only [hlb, Bool.false_eq_true, ↓reduceIte] at hnotclose ⊢
        by_cases hrb : (c == '}') = true
        · simp only [hrb, ↓reduceIte, Bool.not_false, Bool.true_and, beq_eq_false_iff_ne] at hnotclose ⊢
          omega
        · simp [hrb]; exact hd

theorem findCloseAux_sound : ∀ (rest : List Char) (st : ScanState) (pos endPos : Nat),
    st.wellFormed →
    findCloseAux st pos rest = some endPos →
    let k := endPos - pos
    rest[k - 1]? = some '}' ∧
    runScan st (rest.take k) = ScanState.init ∧
    (∀ m, 1 ≤ m → m < k → (runScan st (rest.take m)).depth ≥ 1)
  | [], _, _, _, _, h => by simp [findCloseAux] at h
  | c :: cs, st, pos, endPos, ⟨hesc, hd⟩, h => by
    unfold findCloseAux at h
    dsimp only at h
    by_cases hhit : (!st.inString && c == '}' && (stepScan st c).depth == 0) = true
    · rw [ite_eq_left hhit] at h
      injection h with hend
      subst hend
      simp only [Bool.and_eq_true, Bool.not_eq_true', beq_iff_eq] at hhit
      rcases hhit with ⟨⟨hns, rfl⟩, hd0⟩
      have hef : st.escaped = false := hesc hns
      have hstep : stepScan st '}' = ScanState.init := by
        cases st with
        | mk d ins esc =>
          simp only at hns hef
          subst hns; subst hef
          simp only [stepScan, Bool.false_eq_true, ↓reduceIte] at hd0 ⊢
          change ({ depth := d - 1, inString := false, escaped := false } : ScanState) = ScanState.init
          simp only [ScanState.init, ScanState.mk.injEq, and_true]
          exact hd0
      have hk : pos + 1 - pos = 1 := by omega
      refine ⟨?_, ?_, ?_⟩
      · simp [hk]
      · simp [hk, runScan, hstep]
      · intro m hm1 hmk; omega
    · have hhit_f : (!st.inString && c == '}' && (stepScan st c).depth == 0) = false :=
        Bool.eq_false_iff.mpr hhit
      rw [ite_eq_right hhit] at h
      have hbounds := findCloseAux_bounds cs (stepScan st c) (pos + 1) endPos h
      have hwf' : (stepScan st c).wellFormed :=
        ⟨stepScan_preserves_not_inString_escaped st c hesc,
         stepScan_depth_pos_unless_close st c hd hhit_f⟩
      have ⟨hchar, hrun, hmin⟩ := findCloseAux_sound cs (stepScan st c) (pos + 1) endPos hwf' h
      have hk_eq : endPos - pos = (endPos - (pos + 1)) + 1 := by omega
      have hsub_pos : endPos - (pos + 1) ≥ 1 := by omega
      refine ⟨?_, ?_, ?_⟩
      · rw [hk_eq, Nat.add_sub_cancel]
        cases hm : endPos - (pos + 1) with
        | zero => omega
        | succ m' =>
          simp only [List.getElem?_cons_succ]
          simpa [hm] using hchar
      · rw [hk_eq, List.take_succ_cons, runScan]
        exact hrun
      · intro m hm1 hmk
        cases m with
        | zero => omega
        | succ m' =>
          rw [List.take_succ_cons, runScan]
          cases m' with
          | zero =>
            simp only [List.take_zero, runScan]
            exact hwf'.2
          | succ m'' =>
            exact hmin (m'' + 1) (by omega) (by omega)

/-- Slice helper matching JS `text.slice(start, endPos)`. -/
def slice (cs : List Char) (start endPos : Nat) : List Char :=
  (cs.drop start).take (endPos - start)

theorem findClose_sound {cs : List Char} {start endPos : Nat}
    (h : findClose cs start = some endPos) :
    start + 1 < endPos ∧
    endPos ≤ cs.length ∧
    cs[start]? = some '{' ∧
    cs[endPos - 1]? = some '}' ∧
    runScan ScanState.init (slice cs start endPos) = ScanState.init ∧
    (∀ m, 1 ≤ m → m < endPos - start → (runScan ScanState.init ((slice cs start endPos).take m)).depth ≥ 1) := by
  unfold findClose at h
  cases hdrop : cs.drop start with
  | nil => rw [hdrop] at h; cases h
  | cons c rest =>
    rw [hdrop] at h
    cases hc : (c == '{') with
    | false =>
      have hne : c ≠ '{' := fun heq => by simp [heq] at hc
      split at h
      · rename_i r heq; injection heq with hce; exact absurd hce hne
      · cases h
    | true =>
      have hce : c = '{' := beq_iff_eq.mp hc
      subst hce
      simp only at h
      have hstart_lt : start < cs.length :=
        Nat.lt_of_not_ge fun hge => by
          have : cs.drop start = [] := List.drop_eq_nil_of_le hge
          rw [this] at hdrop; cases hdrop
      have hlen_rest : rest.length = cs.length - start - 1 := by
        have := congrArg List.length hdrop
        simp at this
        omega
      have ⟨hb1, hb2⟩ := findCloseAux_bounds rest { depth := 1, inString := false, escaped := false } (start + 1) endPos h
      have hwf0 : ({ depth := 1, inString := false, escaped := false } : ScanState).wellFormed :=
        ⟨fun _ => rfl, Nat.le_refl 1⟩
      have ⟨hchar, hrun, hmin⟩ := findCloseAux_sound rest _ (start + 1) endPos hwf0 h
      have hstart_char : cs[start]? = some '{' := by
        have hget0 := congrArg (fun l => l[0]?) hdrop
        simp [List.getElem?_drop] at hget0
        exact hget0
      have hend_char : cs[endPos - 1]? = some '}' := by
        have hidx : endPos - 1 = start + (endPos - (start + 1)) := by omega
        rw [hidx]
        have hget := congrArg (fun l => l[endPos - (start + 1)]?) hdrop
        simp only [List.getElem?_drop] at hget
        rw [hget]
        have hpos : endPos - (start + 1) ≥ 1 := by omega
        cases hk : endPos - (start + 1) with
        | zero => omega
        | succ k' =>
          simp only [List.getElem?_cons_succ]
          simpa [hk] using hchar
      have hslice_eq : slice cs start endPos = '{' :: rest.take (endPos - (start + 1)) := by
        unfold slice
        rw [hdrop]
        have hlen_eq : endPos - start = (endPos - (start + 1)) + 1 := by omega
        rw [hlen_eq, List.take_succ_cons]
      have hstep_open : stepScan ScanState.init '{' = { depth := 1, inString := false, escaped := false } := rfl
      refine ⟨hb1, by omega, hstart_char, hend_char, ?_, ?_⟩
      · rw [hslice_eq, runScan, hstep_open]
        exact hrun
      · intro m hm1 hmk
        rw [hslice_eq]
        cases m with
        | zero => omega
        | succ m' =>
          rw [List.take_succ_cons, runScan, hstep_open]
          cases m' with
          | zero =>
            simp only [List.take_zero, runScan]
            exact Nat.le_refl 1
          | succ m'' =>
            have htake : (rest.take (endPos - (start + 1))).take (m'' + 1) = rest.take (m'' + 1) := by
              rw [List.take_take, Nat.min_eq_left (by omega)]
            rw [htake]
            exact hmin (m'' + 1) (by omega) (by omega)

/-- Outer loop of `Agent.scanBalancedJsonObjects` (lines 298-340 of `src/Agent.ts`),
    parameterized by an arbitrary JSON validator oracle `accept`.
    Proven totally terminating by Lean's kernel via well-founded descent on `cs.length - i`. -/
def scanBalancedFrom (accept : List Char → Bool) (cs : List Char) (i : Nat) : List (Nat × Nat) :=
  if hlt : i < cs.length then
    match hfc : findClose cs i with
    | some endPos =>
      if accept (slice cs i endPos) then
        have _ : cs.length - endPos < cs.length - i := by
          have ⟨hb1, _⟩ := findClose_sound hfc
          omega
        (i, endPos) :: scanBalancedFrom accept cs endPos
      else
        have _ : cs.length - (i + 1) < cs.length - i := by omega
        scanBalancedFrom accept cs (i + 1)
    | none =>
      have _ : cs.length - (i + 1) < cs.length - i := by omega
      scanBalancedFrom accept cs (i + 1)
  else
    []
termination_by cs.length - i

def scanBalancedSpans (accept : List Char → Bool) (cs : List Char) : List (Nat × Nat) :=
  scanBalancedFrom accept cs 0

/-- Every span emitted by `scanBalancedFrom` starts at or after `i`, is strictly bounded,
    balanced, accepted by `accept`, and all spans are pairwise non-overlapping & ordered. -/
def SpansOrderedFrom (minStart : Nat) : List (Nat × Nat) → Prop
  | [] => True
  | (s, e) :: rest => minStart ≤ s ∧ s + 1 < e ∧ SpansOrderedFrom e rest

theorem scanBalancedFrom_eq_end (accept : List Char → Bool) (cs : List Char) {i : Nat}
    (hge : ¬ i < cs.length) :
    scanBalancedFrom accept cs i = [] := by
  unfold scanBalancedFrom
  rw [dite_eq_right hge]

theorem scanBalancedFrom_eq_none (accept : List Char → Bool) (cs : List Char) {i : Nat}
    (hlt : i < cs.length) (hnone : findClose cs i = none) :
    scanBalancedFrom accept cs i = scanBalancedFrom accept cs (i + 1) := by
  conv => lhs; unfold scanBalancedFrom
  rw [dite_eq_left hlt]
  split
  · rename_i endPos hfc; rw [hnone] at hfc; cases hfc
  · rfl

theorem scanBalancedFrom_eq_accept (accept : List Char → Bool) (cs : List Char) {i endPos : Nat}
    (hlt : i < cs.length) (hfc : findClose cs i = some endPos)
    (hacc : accept (slice cs i endPos) = true) :
    scanBalancedFrom accept cs i = (i, endPos) :: scanBalancedFrom accept cs endPos := by
  conv => lhs; unfold scanBalancedFrom
  rw [dite_eq_left hlt]
  split
  · rename_i e he
    rw [hfc] at he
    injection he with hEq
    subst hEq
    simp [hacc]
  · rename_i he; rw [hfc] at he; cases he

theorem scanBalancedFrom_eq_reject (accept : List Char → Bool) (cs : List Char) {i endPos : Nat}
    (hlt : i < cs.length) (hfc : findClose cs i = some endPos)
    (hrej : accept (slice cs i endPos) = false) :
    scanBalancedFrom accept cs i = scanBalancedFrom accept cs (i + 1) := by
  conv => lhs; unfold scanBalancedFrom
  rw [dite_eq_left hlt]
  split
  · rename_i e he
    rw [hfc] at he
    injection he with hEq
    subst hEq
    simp [hrej]
  · rfl

/-- An arbitrary prefix of unmatched openings and rejected candidates cannot
    hide the first accepted object, even if it lies inside a rejected span. -/
theorem scanBalancedFrom_first_accepted (accept : List Char → Bool) (cs : List Char)
    (start target stop : Nat) (hle : start ≤ target)
    (before : ∀ i, start ≤ i → i < target → ∀ j,
      findClose cs i = some j → accept (slice cs i j) = false)
    (found : findClose cs target = some stop)
    (accepted : accept (slice cs target stop) = true) :
    scanBalancedFrom accept cs start = (target, stop) :: scanBalancedFrom accept cs stop := by
  obtain ⟨hmin, hmax, _⟩ := findClose_sound found
  by_cases heq : start = target
  · subst start
    exact scanBalancedFrom_eq_accept accept cs (by omega) found accepted
  · have step : scanBalancedFrom accept cs start = scanBalancedFrom accept cs (start + 1) := by
      cases h : findClose cs start with
      | none => exact scanBalancedFrom_eq_none accept cs (by omega) h
      | some j =>
        exact scanBalancedFrom_eq_reject accept cs (by omega) h
          (before start (by omega) (by omega) j h)
    rw [step]
    exact scanBalancedFrom_first_accepted accept cs (start + 1) target stop (by omega)
      (fun i hi => before i (by omega)) found accepted
termination_by target - start
decreasing_by omega

theorem scanBalancedFrom_sound (accept : List Char → Bool) (cs : List Char) (i : Nat) :
    SpansOrderedFrom i (scanBalancedFrom accept cs i) ∧
    (∀ s e, (s, e) ∈ scanBalancedFrom accept cs i →
      s + 1 < e ∧ e ≤ cs.length ∧
      cs[s]? = some '{' ∧ cs[e - 1]? = some '}' ∧
      accept (slice cs s e) = true ∧
      runScan ScanState.init (slice cs s e) = ScanState.init) ∧
    2 * (scanBalancedFrom accept cs i).length ≤ cs.length - i := by
  by_cases hlt : i < cs.length
  · cases hfc : findClose cs i with
    | none =>
      rw [scanBalancedFrom_eq_none accept cs hlt hfc]
      have ⟨hord, hmem, hlen⟩ := scanBalancedFrom_sound accept cs (i + 1)
      have hord_le : SpansOrderedFrom i (scanBalancedFrom accept cs (i + 1)) := by
        cases hres : scanBalancedFrom accept cs (i + 1) with
        | nil => trivial
        | cons hd tl =>
          rw [hres] at hord
          have hhd := hord.1
          exact ⟨by omega, hord.2.1, hord.2.2⟩
      exact ⟨hord_le, hmem, by omega⟩
    | some endPos =>
      have hsound := findClose_sound hfc
      cases hacc : accept (slice cs i endPos) with
      | true =>
        rw [scanBalancedFrom_eq_accept accept cs hlt hfc hacc]
        have _ : cs.length - endPos < cs.length - i := by omega
        have ⟨hord, hmem, hlen⟩ := scanBalancedFrom_sound accept cs endPos
        refine ⟨⟨Nat.le_refl i, hsound.1, hord⟩, ?_, ?_⟩
        · intro s e hse
          rcases List.mem_cons.mp hse with heq | htail
          · injection heq with hs he
            subst hs; subst he
            exact ⟨hsound.1, hsound.2.1, hsound.2.2.1, hsound.2.2.2.1, hacc, hsound.2.2.2.2.1⟩
          · exact hmem s e htail
        · simp only [List.length_cons]
          omega
      | false =>
        rw [scanBalancedFrom_eq_reject accept cs hlt hfc hacc]
        have ⟨hord, hmem, hlen⟩ := scanBalancedFrom_sound accept cs (i + 1)
        have hord_le : SpansOrderedFrom i (scanBalancedFrom accept cs (i + 1)) := by
          cases hres : scanBalancedFrom accept cs (i + 1) with
          | nil => trivial
          | cons hd tl =>
            rw [hres] at hord
            have hhd := hord.1
            exact ⟨by omega, hord.2.1, hord.2.2⟩
        exact ⟨hord_le, hmem, by omega⟩
  · rw [scanBalancedFrom_eq_end accept cs hlt]
    exact ⟨trivial, (fun _ _ h => by cases h), by simp⟩
termination_by cs.length - i

/-- Main soundness + non-overlapping + linear-bound theorem for `scanBalancedSpans`. -/
theorem scanBalancedSpans_sound (accept : List Char → Bool) (cs : List Char) :
    SpansOrderedFrom 0 (scanBalancedSpans accept cs) ∧
    (∀ s e, (s, e) ∈ scanBalancedSpans accept cs →
      s + 1 < e ∧ e ≤ cs.length ∧
      cs[s]? = some '{' ∧ cs[e - 1]? = some '}' ∧
      accept (slice cs s e) = true ∧
      runScan ScanState.init (slice cs s e) = ScanState.init) ∧
    2 * (scanBalancedSpans accept cs).length ≤ cs.length := by
  simpa [scanBalancedSpans] using scanBalancedFrom_sound accept cs 0

/-! ## 3. Concrete Executable Witness Proofs -/

theorem safeRelative_valid_src :
    safeRelative ['s', 'r', 'c', '/', 'a', '.', 't', 's'] = true := by decide
theorem safeRelative_rejects_parent :
    safeRelative ['.', '.', '/', 'x'] = false := by decide
theorem safeRelative_rejects_backslash_parent :
    safeRelative ['a', '\\', '.', '.', '\\', 'b'] = false := by decide
theorem safeRelative_rejects_unix_abs :
    safeRelative ['/', 'e', 't', 'c'] = false := by decide
theorem safeRelative_rejects_win_drive :
    safeRelative ['C', ':', '\\', 'w', 'i', 'n'] = false := by decide
theorem safeRelative_rejects_nul :
    safeRelative ['a', '\x00', 'b'] = false := by decide
theorem safeRelative_rejects_dot :
    safeRelative ['.', '/'] = false := by decide

theorem findClose_ignores_braces_in_strings :
    findClose ['{', '"', 'a', '"', ':', '"', '}', '\\', '"', '"', '}', ' ', 'x'] 0 = some 11 := by
  decide

theorem scanBalancedSpans_finds_two_objects :
    scanBalancedSpans (fun _ => true)
      ['p', '{', '"', '}', '"', '}', ' ', '{', '1', '}'] = [(1, 6), (7, 10)] := by
  unfold scanBalancedSpans
  rw [scanBalancedFrom_eq_none (i := 0) _ _ (by decide) (by decide)]
  rw [scanBalancedFrom_eq_accept (i := 1) (endPos := 6) _ _ (by decide) (by decide) rfl]
  rw [scanBalancedFrom_eq_none (i := 6) _ _ (by decide) (by decide)]
  rw [scanBalancedFrom_eq_accept (i := 7) (endPos := 10) _ _ (by decide) (by decide) rfl]
  rw [scanBalancedFrom_eq_end (i := 10) _ _ (by decide)]

/-! ## 3. Parameter repair on UTF-16 code units

Given the root position and width found by the parser, slicing at those
offsets preserves the type and trailing text even if either contains the old
name. Parser boundaries are exercised separately in test/doc-tags.test.ts. -/

def renameRoot (line : List UInt16) (start width : Nat) (newName : List UInt16) : List UInt16 :=
  line.take start ++ newName ++ line.drop (start + width)

theorem renameRoot_preserves_surroundings (pre name post replacement : List UInt16) :
    renameRoot (pre ++ name ++ post) pre.length name.length replacement =
      pre ++ replacement ++ post := by
  unfold renameRoot
  rw [← List.length_append, List.drop_left, List.append_assoc pre name, List.take_left]

end CommentsFormal
