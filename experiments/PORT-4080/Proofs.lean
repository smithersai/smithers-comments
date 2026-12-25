import Kernel
/-! What an accepted certificate means. No `sorry`, no added axioms (`#print axioms` at the end). -/
namespace Seal

abbrev bytesOf (b : ByteArray) : List UInt8 := b.data.toList

/-! ## The packed loop computes the specification -/

theorem loop_eq_run (l : Lang) (src : ByteArray) (i : Nat) (s : St) :
    loop l src i s = run l s ((bytesOf src).drop i) := by
  unfold loop
  split
  · rename_i h
    rw [loop_eq_run l src (i + 1)]
    have hlen : i < (bytesOf src).length := by simpa [bytesOf] using h
    rw [List.drop_eq_getElem_cons hlen]
    rfl
  · rename_i h
    have : (bytesOf src).length ≤ i := by simpa [bytesOf] using h
    rw [List.drop_eq_nil_of_le this]; rfl
termination_by src.size - i

/-! ## Acceptance is equality of canonical streams -/

theorem eqFrom_sound (a b : ByteArray) (i : Nat) (h : eqFrom a b i = true) :
    ∀ j, i ≤ j → (ha : j < a.size) → (hb : j < b.size) → a[j] = b[j] := by
  unfold eqFrom at h
  intro j hij ha hb
  split at h
  · simp only [Bool.and_eq_true, beq_iff_eq] at h
    rcases Nat.eq_or_lt_of_le hij with rfl | hlt
    · exact h.1
    · exact eqFrom_sound a b (i + 1) h.2 j hlt ha hb
  · rename_i hn; exact absurd ⟨by omega, by omega⟩ hn
termination_by a.size - i

theorem same_sound {a b : ByteArray} (h : same a b = true) : a = b := by
  simp only [same, Bool.and_eq_true, beq_iff_eq] at h
  exact ByteArray.ext_getElem h.1 fun j ha hb => eqFrom_sound a b 0 h.2 j (Nat.zero_le _) ha hb

/-- A sealed pair has one shared canonical code stream, and neither side was refused. -/
theorem certify_sound {l : Lang} {a b : ByteArray} (h : certify l a b = .sealed) :
    ∃ code, canon l a = .ok code ∧ canon l b = .ok code := by
  unfold certify at h
  split at h
  · rename_i x y hx hy
    split at h
    · rename_i hs; exact ⟨x, hx, by rw [hy, same_sound hs]⟩
    · cases h
  · cases h
  · cases h

/-! ## Output is append-only, so a divergence can never be repaired by later bytes -/

theorem apply_prefix (out : ByteArray) (e : Emit) : bytesOf out <+: bytesOf (e.apply out) := by
  cases e with
  | none => exact List.prefix_refl _
  | byte b => exact ⟨[b], by simp [Emit.apply, bytesOf]⟩
  | arr a => exact ⟨bytesOf a, by simp [Emit.apply, bytesOf]⟩

theorem run_prefix (l : Lang) (bs : List UInt8) (s : St) : bytesOf s.out <+: bytesOf (run l s bs).out := by
  induction bs generalizing s with
  | nil => exact List.prefix_refl _
  | cons b bs ih => exact (apply_prefix s.out _).trans (ih (step l s b))

theorem canon_out {l : Lang} {src code : ByteArray} (h : canon l src = .ok code) :
    ∃ s0 : St, bytesOf s0.out = [] ∧ s0.c = {} ∧ code = (run l s0 (bytesOf src ++ [10])).out := by
  unfold canon at h
  split at h
  · refine ⟨{ out := .emptyWithCapacity src.size }, rfl, rfl, ?_⟩
    rw [loop_eq_run] at h
    simp only [List.drop_zero] at h
    split at h
    · cases h
    · split at h
      · injection h with h; rw [← h]; simp [run, List.foldl_append]
      · cases h
    · cases h
  · cases h

/-- Positions where byte `x` is copied to the output unchanged. -/
def Copies (l : Lang) (s : St) (x : UInt8) : Prop := (step l s x).out = s.out.push x

theorem diverge {l : Lang} {s : St} {x y : UInt8} (hx : Copies l s x) (hy : Copies l s y) (hne : x ≠ y)
    (u v : List UInt8) : (run l s (x :: u)).out ≠ (run l s (y :: v)).out := by
  intro h
  have px := run_prefix l u (step l s x)
  have py := run_prefix l v (step l s y)
  rw [hx] at px; rw [hy] at py
  have h' : (run l (step l s x) u).out = (run l (step l s y) v).out := h
  rw [h'] at px
  have := List.prefix_of_prefix_length_le px py (by simp [bytesOf])
  simp only [bytesOf, ByteArray.data_push, Array.toList_push] at this
  have heq := this.eq_of_length (by simp)
  simp at heq
  exact hne heq

/-- Whole-file form: if two files agree up to a position where both next bytes are copied and those
    bytes differ, no remaining content of either file can make the kernel seal the pair. -/
theorem edit_never_sealed {l : Lang} {a b : ByteArray} {pre u v : List UInt8} {x y : UInt8}
    (ha : bytesOf a = pre ++ x :: u) (hb : bytesOf b = pre ++ y :: v) (hne : x ≠ y)
    (hx : ∀ s0 : St, bytesOf s0.out = [] → s0.c = {} → Copies l (run l s0 pre) x)
    (hy : ∀ s0 : St, bytesOf s0.out = [] → s0.c = {} → Copies l (run l s0 pre) y) :
    certify l a b ≠ .sealed := by
  intro h
  obtain ⟨code, h1, h2⟩ := certify_sound h
  obtain ⟨s0, e0, c0, r1⟩ := canon_out h1
  obtain ⟨s1, e1, c1, r2⟩ := canon_out h2
  have hs : s0 = s1 := by
    cases s0; cases s1
    simp only at e0 e1 c0 c1
    subst c0; subst c1
    congr 1
    apply ByteArray.ext; apply Array.ext'
    exact e0.trans e1.symm
  subst hs
  rw [ha, List.append_assoc] at r1
  rw [hb, List.append_assoc] at r2
  simp only [run, List.foldl_append, List.cons_append] at r1 r2
  exact diverge (hx s0 e0 c0) (hy s0 e0 c0) hne (u ++ [10]) (v ++ [10]) (r1.symm.trans r2)

/-! ### Which positions copy -/

/-- Inside a quoted string every byte but the quote, a backslash and a line break is copied: a `//`, `#`
    or `/*` there is never treated as a comment. -/
theorem string_copies {l : Lang} {s : St} {q x : UInt8} (hm : s.c.mode = .str q)
    (h1 : x ≠ q) (h2 : x ≠ 92) (h3 : x ≠ 10) : Copies l s x := by
  simp [Copies, step, ctl, hm, h1, h2, h3, Emit.apply]

theorem raw_copies {l : Lang} {s : St} {x : UInt8} (hm : s.c.mode = .raw) : Copies l s x := by
  simp only [Copies, step, ctl, hm]; split <;> rfl

theorem template_copies {l : Lang} {s : St} {x : UInt8} (hm : s.c.mode = .tmpl) : Copies l s x := by
  simp only [Copies, step, ctl, hm]; (repeat' split) <;> rfl

theorem ident_copies {l : Lang} {s : St} {x : UInt8} (hm : s.c.mode = .code) (hg : s.c.gap = 0)
    (hw : s.c.ws.isEmpty = true) (hi : isIdent x = true) : Copies l s x := by
  simp only [Copies, step, ctl, hm, codeB, hi, sig, hg, hw]
  simp only [ite_true, beq_self_eq_true, Bool.and_self]
  split <;> rfl

/-! ## Inert comments are invisible: any comment can be written, rewritten or deleted -/

theorem line_body (l : Lang) (body : List UInt8) (hb : (10 : UInt8) ∉ body) (s : St) (hm : s.c.mode = .line) :
    run l s body = ⟨{ s.c with com := body.foldl ByteArray.push s.c.com }, s.out⟩ := by
  induction body generalizing s with
  | nil => rfl
  | cons b bs ih =>
    have hb1 : b ≠ 10 := fun h => hb (by simp [h])
    have hb2 : (10 : UInt8) ∉ bs := fun h => hb (by simp [h])
    have hs : step l s b = ⟨{ s.c with com := s.c.com.push b }, s.out⟩ := by
      simp [step, ctl, hm, hb1, Emit.apply]
    show run l (step l s b) bs = _
    rw [hs]; exact ih hb2 ⟨{ s.c with com := s.c.com.push b }, s.out⟩ hm

/-- In TypeScript, JavaScript and Go, `// body` before a line break leaves exactly the state the bare line
    break leaves, for every body that no tool reads. -/
theorem line_comment_invisible (l : Lang) (hl : l ≠ .py) (s : St) (body : List UInt8)
    (hb : (10 : UInt8) ∉ body) (hm : s.c.mode = .code) (hj : s.c.joined = false)
    (hd : isMark l (body.foldl ByteArray.push ((ByteArray.empty.push 47).push 47)) = false)
    (ho : isGoOutput (body.foldl ByteArray.push ((ByteArray.empty.push 47).push 47)) = false) :
    run l s (47 :: 47 :: body ++ [10]) = run l s [10] := by
  have h1 : step l s 47 = ⟨{ s.c with mode := .slash }, s.out⟩ := by
    cases l <;> first | exact absurd rfl hl | simp [step, ctl, hm, codeB, isIdent, Emit.apply]
  have h2 : step l ⟨{ s.c with mode := .slash }, s.out⟩ 47 =
      ⟨{ s.c with mode := .line, com := (ByteArray.empty.push 47).push 47 }, s.out⟩ := by
    simp [step, ctl, Emit.apply]
  have h3 : run l s (47 :: 47 :: body ++ [10]) =
      step l (run l (step l (step l s 47) 47) body) 10 := by
    simp [run, List.foldl_append]
  rw [h3, h1, h2, line_body l body hb _ rfl]
  show step l _ 10 = step l s 10
  simp [step, ctl, hm, codeB, isIdent, endComment, hd, ho, newline, hj, Emit.apply]

/-- Python form: `# body` before a line break. -/
theorem hash_comment_invisible (s : St) (body : List UInt8)
    (hb : (10 : UInt8) ∉ body) (hm : s.c.mode = .code) (hj : s.c.joined = false)
    (hd : isMark .py (body.foldl ByteArray.push (ByteArray.empty.push 35)) = false) :
    run .py s (35 :: body ++ [10]) = run .py s [10] := by
  have h1 : step .py s 35 = ⟨{ s.c with mode := .line, com := ByteArray.empty.push 35 }, s.out⟩ := by
    simp [step, ctl, hm, codeB, isIdent, hj, Emit.apply]
  have h3 : run .py s (35 :: body ++ [10]) = step .py (run .py (step .py s 35) body) 10 := by
    simp [run, List.foldl_append]
  rw [h3, h1, line_body .py body hb _ rfl]
  show step .py _ 10 = step .py s 10
  simp [step, ctl, hm, codeB, isIdent, endComment, hd, newline, hj, Emit.apply]

#print axioms certify_sound
#print axioms edit_never_sealed
#print axioms line_comment_invisible
#print axioms hash_comment_invisible
end Seal
