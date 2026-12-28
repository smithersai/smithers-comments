/- The name-level plan in DocTags.repairParamTags, after syntax has been parsed.
   Every occurrence of a stale name uses the same index into the missing parameters.
   The oracle compares this plan with the names parsed from the repaired text. -/
namespace ParamRepair

def missing (params tags : List String) : List String :=
  params.filter (fun name => !(tags.contains name))

def stale (params tags : List String) : List String :=
  (tags.filter (fun name => !(params.contains name))).eraseDups

def replacement (params tags : List String) (name : String) : Option String :=
  if name ∈ params then some name
  else (missing params tags)[(stale params tags).idxOf name]?

def repair (params tags : List String) : List String :=
  tags.filterMap (replacement params tags)

theorem keep_documented {params : List String} (tags : List String) {name : String}
    (present : name ∈ params) : replacement params tags name = some name := by
  simp [replacement, present]

/-- A stale name can only consume a parameter that was absent from the original tags. -/
theorem rename_fresh {params tags : List String} {name result : String}
    (absent : name ∉ params) (used : replacement params tags name = some result) :
    result ∈ params ∧ result ∉ tags := by
  rw [replacement, ite_eq_right absent] at used
  have hit : result ∈ missing params tags := List.mem_of_getElem? used
  simpa [missing] using hit

theorem all_documented (params tags : List String) {name : String}
    (hit : name ∈ repair params tags) : name ∈ params := by
  obtain ⟨old, _, used⟩ := List.mem_filterMap.mp hit
  by_cases present : old ∈ params
  · rw [keep_documented tags present] at used
    exact Option.some.inj used ▸ present
  · exact (rename_fresh present used).1

/-- Already correct tags, including repeats, keep their original order. -/
theorem fixed_point (params tags : List String) (valid : ∀ t ∈ tags, t ∈ params) :
    repair params tags = tags := by
  suffices ∀ names : List String, (∀ t ∈ names, t ∈ params) →
      names.filterMap (replacement params tags) = names from this tags valid
  intro names
  induction names with
  | nil => simp
  | cons hd tl ih =>
    intro h
    have head := h hd (by simp)
    have tail : ∀ t ∈ tl, t ∈ params := fun t ht => h t (by simp [ht])
    simp [keep_documented tags head, ih tail]

theorem idempotent (params tags : List String) :
    repair params (repair params tags) = repair params tags :=
  fixed_point params _ (fun _ h => all_documented params tags h)

end ParamRepair
