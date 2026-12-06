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

end Projection
