/**
 * Schema drift & breaking-change differ between two Operational Ontology specs.
 */

export function diffOntologies(beforeSpec, afterSpec) {
  const beforeObjs = new Map((beforeSpec?.objectTypes || []).map((o) => [o.name, o]));
  const afterObjs = new Map((afterSpec?.objectTypes || []).map((o) => [o.name, o]));

  const addedObjectTypes = [];
  const removedObjectTypes = [];
  const propertyChanges = [];
  const newlyExposedSensitive = [];

  for (const [name, afterObj] of afterObjs.entries()) {
    if (!beforeObjs.has(name)) {
      addedObjectTypes.push(name);
      for (const p of afterObj.properties || []) {
        if (p.sensitivity) {
          newlyExposedSensitive.push({
            objectType: name,
            property: p.column,
            sensitivity: p.sensitivity,
          });
        }
      }
      continue;
    }

    const beforeObj = beforeObjs.get(name);
    const beforeProps = new Map((beforeObj.properties || []).map((p) => [p.column, p]));
    const afterProps = new Map((afterObj.properties || []).map((p) => [p.column, p]));

    for (const [col, ap] of afterProps.entries()) {
      if (!beforeProps.has(col)) {
        propertyChanges.push({
          objectType: name,
          property: col,
          change: 'added',
          breaking: false,
          afterType: ap.type,
        });
        if (ap.sensitivity) {
          newlyExposedSensitive.push({
            objectType: name,
            property: col,
            sensitivity: ap.sensitivity,
          });
        }
      } else {
        const bp = beforeProps.get(col);
        if (bp.semanticType !== ap.semanticType || bp.type !== ap.type) {
          propertyChanges.push({
            objectType: name,
            property: col,
            change: 'type_changed',
            breaking: bp.semanticType !== ap.semanticType,
            beforeType: bp.type,
            afterType: ap.type,
          });
        }
        if (bp.nullable && !ap.nullable) {
          propertyChanges.push({
            objectType: name,
            property: col,
            change: 'made_not_null',
            breaking: true,
          });
        }
      }
    }

    for (const col of beforeProps.keys()) {
      if (!afterProps.has(col)) {
        propertyChanges.push({
          objectType: name,
          property: col,
          change: 'removed',
          breaking: true,
        });
      }
    }
  }

  for (const name of beforeObjs.keys()) {
    if (!afterObjs.has(name)) {
      removedObjectTypes.push(name);
    }
  }

  const beforeLinks = new Map((beforeSpec?.linkTypes || []).map((l) => [l.id, l]));
  const afterLinks = new Map((afterSpec?.linkTypes || []).map((l) => [l.id, l]));

  const addedLinkTypes = [...afterLinks.keys()].filter((id) => !beforeLinks.has(id));
  const removedLinkTypes = [...beforeLinks.keys()].filter((id) => !afterLinks.has(id));

  const breakingChanges =
    removedObjectTypes.length +
    removedLinkTypes.length +
    propertyChanges.filter((c) => c.breaking).length;

  return {
    hasChanges:
      addedObjectTypes.length > 0 ||
      removedObjectTypes.length > 0 ||
      addedLinkTypes.length > 0 ||
      removedLinkTypes.length > 0 ||
      propertyChanges.length > 0,
    breakingChanges,
    addedObjectTypes,
    removedObjectTypes,
    addedLinkTypes,
    removedLinkTypes,
    propertyChanges,
    newlyExposedSensitive,
  };
}
