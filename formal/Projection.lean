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
