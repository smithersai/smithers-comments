namespace Projection

def span (prior count : Nat) := (prior + 1, prior + count)

theorem length_exact (prior count : Nat) (h : count > 0) :
    (span prior count).2 - (span prior count).1 + 1 = count := by
  unfold span
  simp
  <;> omega

theorem ordered (prior a b : Nat) :
    (span prior a).2 < (span (prior + a) b).1 := by
  exact Nat.lt_succ_self _

theorem span_split_membership (prior a b line : Nat) :
    ((span prior (a + b)).1 ≤ line ∧ line ≤ (span prior (a + b)).2) ↔
      ((span prior a).1 ≤ line ∧ line ≤ (span prior a).2) ∨
      ((span (prior + a) b).1 ≤ line ∧ line ≤ (span (prior + a) b).2) := by
  simp only [span]
  constructor
  · intro h
    by_cases ha : line ≤ prior + a
    · exact Or.inl ⟨h.1, ha⟩
    · exact Or.inr ⟨by omega, by omega⟩
  · intro h
    rcases h with ⟨hl, hu⟩ | ⟨hl, hu⟩ <;> constructor <;> omega

end Projection

namespace Projection

/-- The one-based interval occupied by a block appended after prior virtual lines. -/
def covers (prior count line : Nat) : Prop :=
  (span prior count).1 ≤ line ∧ line ≤ (span prior count).2

/-- The inclusive coordinates represent precisely the zero-based offsets of emitted lines. -/
theorem offset_iff (prior count offset : Nat) :
    covers prior count (prior + 1 + offset) ↔ offset < count := by
  simp only [covers, span]
  omega

/-- Inverting a line-map lookup recovers a valid body index and reconstructs the input line. -/
theorem recover_offset (prior count line : Nat) (h : covers prior count line) :
    line - (prior + 1) < count ∧ prior + 1 + (line - (prior + 1)) = line := by
  simp only [covers, span] at h
  omega

/-- Inserting preceding prose shifts both ends of the mapping by exactly the same amount. -/
theorem prefix_translation (prior count line added : Nat) :
    covers (prior + added) count (line + added) ↔ covers prior count line := by
  simp only [covers, span]
  omega

/-- Splitting a rendered comment into chunks preserves each line's offset within its chunk. -/
theorem split_offset (prior a b offset : Nat) (inside : offset < a + b) (right : a ≤ offset) :
    covers (prior + a) b (prior + 1 + offset) ∧
      prior + 1 + offset - (prior + a + 1) = offset - a := by
  simp only [covers, span]
  omega

/-- Distinct non-inline comments cannot own the same rendered line, even with intervening code. -/
theorem disjoint_blocks (prior a gap b line : Nat) (left : covers prior a line) :
    ¬ covers (prior + a + gap) b line := by
  simp only [covers, span] at *
  omega

/-- A single source line between the before and after buckets belongs to neither comment. -/
theorem source_line_gap (prior before after line : Nat)
    (inside : covers prior (before + 1 + after) line) :
    (¬ covers prior before line ∧ ¬ covers (prior + before + 1) after line) ↔
      line = prior + before + 1 := by
  simp only [covers, span] at *
  omega

/-- The stored endpoints determine both the insertion position and size, even for an empty block. -/
theorem unique_span (prior count other size : Nat) (same : span prior count = span other size) :
    prior = other ∧ count = size := by
  have first := congrArg Prod.fst same
  have last := congrArg Prod.snd same
  change prior + 1 = other + 1 at first
  change prior + count = other + size at last
  omega

/-- A nonempty block lies within another block exactly when its endpoints do. -/
theorem containment_iff (prior count outer size : Nat) (nonempty : count > 0) :
    (∀ line, covers prior count line → covers outer size line) ↔
      outer ≤ prior ∧ prior + count ≤ outer + size := by
  simp only [covers, span]
  constructor
  · intro h
    have lower := h (prior + 1) ⟨by omega, by omega⟩
    have upper := h (prior + count) ⟨by omega, by omega⟩
    omega
  · intro h line inside
    omega

end Projection
