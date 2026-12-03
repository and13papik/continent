-- Extend the existing append-only audit. No backfill or changes to saved state.
CREATE OR REPLACE FUNCTION public.continental_financial_changes(previous jsonb, following jsonb)
RETURNS TABLE(collection text, record_id text, before_value jsonb, after_value jsonb)
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  field_name text;
  b jsonb;
  a jsonb;
  keyed boolean;
BEGIN
  -- Explicit allowlist excludes credentials, documents and sync-only metadata.
  FOREACH field_name IN ARRAY ARRAY[
    'incomeData','operationsData','ownerExpenses','ownerManualIncomes','ownerAdvances',
    'modelBonuses','paidStatuses','advanceRequests','totalTableEntries','accountingPeriods',
    'admins','operatorWallets','operatorAssessments','operatorInternships','operatorWorkDays','rosterData','operators','models','modelGroups',
    'priorityModels','inactiveModels','modelRates','modelDefaultGoals','modelMonthlyPlans'
  ] LOOP
    b := previous -> field_name; a := following -> field_name;
    IF b IS NOT DISTINCT FROM a THEN CONTINUE; END IF;
    keyed := field_name = ANY(ARRAY[
      'incomeData','operationsData','ownerExpenses','ownerManualIncomes','ownerAdvances',
      'modelBonuses','paidStatuses','advanceRequests','totalTableEntries','accountingPeriods',
      'admins','operatorWallets','operatorAssessments','operatorInternships','operatorWorkDays','rosterData','modelGroups'
    ]);
    IF keyed THEN
      b := coalesce(nullif(b, 'null'::jsonb), '[]'::jsonb);
      a := coalesce(nullif(a, 'null'::jsonb), '[]'::jsonb);
      keyed := jsonb_typeof(b) = 'array' AND jsonb_typeof(a) = 'array';
      IF keyed THEN
        -- Unexpected legacy IDs fall back to one complete collection change.
        keyed := (SELECT count(*) = count(DISTINCT value->>'id') FROM jsonb_array_elements(b))
             AND (SELECT count(*) = count(DISTINCT value->>'id') FROM jsonb_array_elements(a));
      END IF;
    END IF;
    IF keyed THEN
      RETURN QUERY
        SELECT field_name, coalesce(o.value->>'id', n.value->>'id'), o.value, n.value
        FROM jsonb_array_elements(b) o
        FULL JOIN jsonb_array_elements(a) n ON o.value->>'id' = n.value->>'id'
        WHERE (o.value - 'updatedAt' - 'createdAt') IS DISTINCT FROM (n.value - 'updatedAt' - 'createdAt');
    ELSIF b IS DISTINCT FROM a THEN
      RETURN QUERY SELECT field_name, '$', b, a;
    END IF;
  END LOOP;
END;
$$;
