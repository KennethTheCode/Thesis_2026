import os
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path

import joblib
import pandas as pd
from database import db
from fastapi import APIRouter, HTTPException, Query
from sklearn.tree import export_text

# Ensure Backend/ and Backend/routers/ are on sys.path
CURRENT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = CURRENT_DIR.parent
for search_dir in (str(BACKEND_DIR), str(CURRENT_DIR)):
    if search_dir not in sys.path:
        sys.path.insert(0, search_dir)

DECISION_TREE_IMPORT_ERROR = ""
try:
    from DecisionTree import (
        ALL_FEATURES,
        CATEGORICAL_FEATURES,
        DEFAULT_CSV_PATH,
        DEFAULT_MODEL_PATH,
        NUMERIC_FEATURES,
        predict_incident_risk,
        train_and_evaluate,
    )
    DECISION_TREE_AVAILABLE = True
except Exception as imp_err:
    DECISION_TREE_AVAILABLE = False
    DECISION_TREE_IMPORT_ERROR = f"{type(imp_err).__name__}: {imp_err}"
    DEFAULT_CSV_PATH = "LEMS_Data_Cleaned_Resolved_5000-v2.csv"
    DEFAULT_MODEL_PATH = "resq_binan_decision_tree.joblib"

MODEL_FILE_PATH = str(BACKEND_DIR / os.path.basename(DEFAULT_MODEL_PATH))
CSV_FILE_PATH = str(BACKEND_DIR / os.path.basename(DEFAULT_CSV_PATH))

router = APIRouter()

BARANGAY_CENTROIDS = {
    "Biñan (Poblacion)": (14.3396, 121.0803, "Biñan City Plaza / Poblacion Center"),
    "Bungahan": (14.3012, 121.0819, "Bungahan Barangay Road"),
    "Canlalay": (14.3469, 121.0764, "Canlalay Manila South Road"),
    "Casile": (14.3372, 121.0912, "Casile Shoreline Zone"),
    "De La Paz": (14.3547, 121.0868, "De La Paz Coastal Road"),
    "Ganado": (14.286388, 121.083155, "Ganado Barangay Road"),
    "Langkiwa": (14.295957, 121.057463, "Langkiwa Barangay Road"),
    "Loma": (14.2921, 121.0648, "Loma Industrial Access Road"),
    "Malaban": (14.348201, 121.089379, "Malaban Lakeside Center"),
    "Malamig": (14.2798, 121.0785, "Malamig SLEX / Industrial Corridor"),
    "Mampalasan": (14.2875, 121.0749, "Mampalasan / LIIP Industrial Zone"),
    "Platero": (14.3532, 121.0731, "Platero National Highway"),
    "San Antonio": (14.3318, 121.0846, "San Antonio National Highway Corridor"),
    "San Francisco (Halang)": (14.3105, 121.0694, "San Francisco (Halang) Road"),
    "San Jose": (14.3418, 121.0854, "San Jose Lakeside District"),
    "San Vicente": (14.3364, 121.0772, "San Vicente Commercial District"),
    "Sto. Domingo": (14.3122, 121.0765, "Sto. Domingo Barangay Center"),
    "Sto. Niño": (14.3274, 121.0738, "Sto. Niño Barangay Road"),
    "Sto. Tomas (Calabuso)": (14.3168, 121.0642, "Sto. Tomas Barangay Center"),
    "Soro-soro": (14.3038, 121.0721, "Soro-soro Barangay Road"),
    "Timbao": (14.2834, 121.0635, "Timbao Barangay Center"),
    "Tubigan": (14.3249, 121.0795, "Tubigan Highway Junction"),
    "Zapote": (14.320307, 121.082189, "Zapote / Alonte Sports Arena Complex"),
}

BARANGAY_SPATIAL_PROFILES = {
    "Biñan (Poblacion)": {"highway": 1, "flood": 1, "pop_tier": "High", "land_use": "Commercial"},
    "Bungahan": {"highway": 0, "flood": 0, "pop_tier": "Low", "land_use": "Agricultural"},
    "Canlalay": {"highway": 1, "flood": 1, "pop_tier": "High", "land_use": "Commercial"},
    "Casile": {"highway": 0, "flood": 1, "pop_tier": "Moderate", "land_use": "Residential"},
    "De La Paz": {"highway": 0, "flood": 1, "pop_tier": "High", "land_use": "Residential"},
    "Ganado": {"highway": 0, "flood": 0, "pop_tier": "Moderate", "land_use": "Residential"},
    "Langkiwa": {"highway": 0, "flood": 0, "pop_tier": "High", "land_use": "Residential"},
    "Loma": {"highway": 0, "flood": 0, "pop_tier": "Moderate", "land_use": "Residential"},
    "Malaban": {"highway": 0, "flood": 1, "pop_tier": "High", "land_use": "Residential"},
    "Malamig": {"highway": 1, "flood": 0, "pop_tier": "Moderate", "land_use": "Industrial"},
    "Mampalasan": {"highway": 1, "flood": 0, "pop_tier": "Moderate", "land_use": "Industrial"},
    "Platero": {"highway": 1, "flood": 0, "pop_tier": "High", "land_use": "Commercial"},
    "San Antonio": {"highway": 1, "flood": 1, "pop_tier": "High", "land_use": "Commercial"},
    "San Francisco (Halang)": {"highway": 0, "flood": 0, "pop_tier": "High", "land_use": "Residential"},
    "San Jose": {"highway": 0, "flood": 1, "pop_tier": "Moderate", "land_use": "Residential"},
    "San Vicente": {"highway": 1, "flood": 0, "pop_tier": "High", "land_use": "Commercial"},
    "Sto. Domingo": {"highway": 0, "flood": 0, "pop_tier": "Moderate", "land_use": "Residential"},
    "Sto. Niño": {"highway": 0, "flood": 0, "pop_tier": "Moderate", "land_use": "Residential"},
    "Sto. Tomas (Calabuso)": {"highway": 0, "flood": 0, "pop_tier": "High", "land_use": "Residential"},
    "Soro-soro": {"highway": 0, "flood": 0, "pop_tier": "Moderate", "land_use": "Residential"},
    "Timbao": {"highway": 0, "flood": 0, "pop_tier": "High", "land_use": "Residential"},
    "Tubigan": {"highway": 1, "flood": 0, "pop_tier": "Moderate", "land_use": "Commercial"},
    "Zapote": {"highway": 1, "flood": 0, "pop_tier": "Moderate", "land_use": "Commercial"},
}


def _build_dt_feature_row(
    barangay: str,
    incident_type: str,
    lat: float,
    lng: float,
    dt: datetime,
    cell_count: int = 1,
) -> dict:
    prof = BARANGAY_SPATIAL_PROFILES.get(
        barangay,
        {"highway": 0, "flood": 0, "pop_tier": "Moderate", "land_use": "Residential"},
    )
    hour = dt.hour
    dow = dt.weekday()
    is_weekend = 1 if dow >= 5 else 0
    shift = (
        "Dawn" if hour < 6
        else ("Morning" if hour < 12 else ("Afternoon" if hour < 18 else "Evening"))
    )
    is_rush = 1 if (not is_weekend and ((6 <= hour <= 9) or (16 <= hour <= 19))) else 0

    return {
        "barangay": barangay,
        "Season": "Wet" if 6 <= dt.month <= 11 else "Dry",
        "Shift": shift,
        "PopDensity_Tier": prof["pop_tier"],
        "LandUse_Type": prof["land_use"],
        "incident_type": incident_type,
        "month": dt.month,
        "DayOfWeek": dow,
        "IsWeekend": is_weekend,
        "Hour": hour,
        "IsRushHour": is_rush,
        "HasNationalHighway": prof["highway"],
        "FloodProne_Zone": prof["flood"],
        "latitude": lat,
        "longitude": lng,
        "Cell_Incident_Count": max(1, cell_count),
    }


def score_live_sos_risk(
    barangay: str,
    incident_type: str,
    lat: float,
    lng: float,
    dt: datetime,
) -> dict:
    """Helper called by incidents.py when a new SOS alert is created."""
    if not DECISION_TREE_AVAILABLE or not os.path.exists(MODEL_FILE_PATH):
        return {"predicted_risk_level": "Moderate", "probabilities": {}}

    try:
        features = _build_dt_feature_row(barangay, incident_type, lat, lng, dt, cell_count=2)
        return predict_incident_risk(features, model_path=MODEL_FILE_PATH)
    except Exception:
        return {"predicted_risk_level": "Moderate", "probabilities": {}}


def retrain_decision_tree_from_csv(csv_bytes: bytes, headers_lower: set) -> bool:
    """Helper called by incidents.py when a labeled ML CSV is uploaded."""
    if not DECISION_TREE_AVAILABLE or not {"risk_level", "season", "shift"}.issubset(headers_lower):
        return False

    try:
        with open(CSV_FILE_PATH, "wb") as f_out:
            f_out.write(csv_bytes)
        train_and_evaluate(
            csv_path=CSV_FILE_PATH,
            model_output_path=MODEL_FILE_PATH,
            print_rules=False,
        )
        return True
    except Exception:
        return False


@router.get("/decision-tree-risk")
async def get_decision_tree_barangay_risk(
    year: str = Query("all"),
    month: str = Query("all"),
    incident_type: str = Query("all"),
):
    if not DECISION_TREE_AVAILABLE:
        raise HTTPException(
            status_code=500,
            detail=f"DecisionTree.py failed to import: {DECISION_TREE_IMPORT_ERROR}",
        )

    try:
        if not os.path.exists(MODEL_FILE_PATH):
            if os.path.exists(CSV_FILE_PATH):
                train_and_evaluate(
                    csv_path=CSV_FILE_PATH,
                    model_output_path=MODEL_FILE_PATH,
                    print_rules=False,
                )
            else:
                raise HTTPException(
                    status_code=404,
                    detail=f"Training CSV ({CSV_FILE_PATH}) not found. Place it in Backend/ to train the model.",
                )

        bundle = joblib.load(MODEL_FILE_PATH)
        pipeline = bundle["pipeline"]
        classifier = pipeline.named_steps["classifier"]
        ohe = pipeline.named_steps["preprocessor"].named_transformers_["cat"]
        feature_names = list(ohe.get_feature_names_out(CATEGORICAL_FEATURES)) + NUMERIC_FEATURES
        classes = [str(c) for c in classifier.classes_]

        mongo_query: dict = {
            "$or": [
                {"status": {"$regex": "^resolved$", "$options": "i"}},
                {"status": {"$exists": False}},
            ]
        }
        if year != "all":
            try:
                mongo_query["year"] = int(year)
            except ValueError:
                pass
        if month != "all":
            try:
                mongo_query["month"] = int(month)
            except ValueError:
                pass
        if incident_type != "all":
            mongo_query["incident_type"] = incident_type.strip().upper()

        docs = await db["incidents"].find(mongo_query).to_list(length=15000)

        # Build feature rows directly from real stored ml_features per incident
        brgy_rows: dict = {b: [] for b in BARANGAY_CENTROIDS}
        for doc in docs:
            b = doc.get("barangay")
            if b not in brgy_rows:
                continue
            ml = doc.get("ml_features") or {}
            prof = BARANGAY_SPATIAL_PROFILES.get(
                b,
                {"highway": 0, "flood": 0, "pop_tier": "Moderate", "land_use": "Residential"},
            )
            m = int(doc.get("month") or 6)
            brgy_rows[b].append({
                "barangay": b,
                "Season": ml.get("season") or ("Wet" if 6 <= m <= 11 else "Dry"),
                "Shift": ml.get("shift") or "Morning",
                "PopDensity_Tier": ml.get("pop_density_tier") or prof["pop_tier"],
                "LandUse_Type": ml.get("land_use_type") or prof["land_use"],
                "incident_type": doc.get("incident_type") or "MEDICAL ASSISTANCE",
                "month": m,
                "DayOfWeek": int(ml.get("day_of_week") or 2),
                "IsWeekend": int(ml.get("is_weekend") or 0),
                "Hour": int(ml.get("hour") or 12),
                "IsRushHour": int(ml.get("is_rush_hour") or 0),
                "HasNationalHighway": int(ml.get("has_national_highway") if ml.get("has_national_highway") is not None else prof["highway"]),
                "FloodProne_Zone": int(ml.get("flood_prone_zone") if ml.get("flood_prone_zone") is not None else prof["flood"]),
                "latitude": float(doc.get("latitude") or BARANGAY_CENTROIDS[b][0]),
                "longitude": float(doc.get("longitude") or BARANGAY_CENTROIDS[b][1]),
                "Cell_Incident_Count": int(ml.get("cell_incident_count") or 1),
            })

        target_month = int(month) if month.isdigit() else datetime.now(timezone.utc).month
        default_season = "Wet" if 6 <= target_month <= 11 else "Dry"

        predictions = []
        for brgy, (lat, lng, landmark) in BARANGAY_CENTROIDS.items():
            prof = BARANGAY_SPATIAL_PROFILES.get(
                brgy,
                {"highway": 0, "flood": 0, "pop_tier": "Moderate", "land_use": "Residential"},
            )
            records = brgy_rows[brgy]
            raw_count = len(records)

            if raw_count > 0:
                df_brgy = pd.DataFrame(records)[ALL_FEATURES]
                preds = [str(p) for p in pipeline.predict(df_brgy)]
                probs_matrix = pipeline.predict_proba(df_brgy)

                avg_probs = probs_matrix.mean(axis=0)
                prob_map = {cls: round(float(p), 4) for cls, p in zip(classes, avg_probs)}

                high_share = preds.count("High") / raw_count
                mod_share = preds.count("Moderate") / raw_count
                if high_share >= 0.25 or max(prob_map, key=prob_map.get) == "High":
                    pred_label = "High"
                elif (high_share + mod_share) >= 0.35 or max(prob_map, key=prob_map.get) == "Moderate":
                    pred_label = "Moderate"
                else:
                    pred_label = "Low"

                confidence = round((preds.count(pred_label) / raw_count) * 100, 1)
                top_type = df_brgy["incident_type"].mode().iloc[0]
            else:
                fallback_row = pd.DataFrame([{
                    "barangay": brgy,
                    "Season": default_season,
                    "Shift": "Afternoon",
                    "PopDensity_Tier": prof["pop_tier"],
                    "LandUse_Type": prof["land_use"],
                    "incident_type": incident_type.strip().upper() if incident_type != "all" else "MEDICAL ASSISTANCE",
                    "month": target_month,
                    "DayOfWeek": 2,
                    "IsWeekend": 0,
                    "Hour": 14,
                    "IsRushHour": 0,
                    "HasNationalHighway": prof["highway"],
                    "FloodProne_Zone": prof["flood"],
                    "latitude": lat,
                    "longitude": lng,
                    "Cell_Incident_Count": 0,
                }])[ALL_FEATURES]
                pred_label = str(pipeline.predict(fallback_row)[0])
                probs = pipeline.predict_proba(fallback_row)[0]
                prob_map = {cls: round(float(p), 4) for cls, p in zip(classes, probs)}
                confidence = round(max(prob_map.values()) * 100, 1)
                top_type = fallback_row["incident_type"].iloc[0]

            reasons = []
            if prof["flood"] == 1:
                reasons.append("Flood-Prone Zone")
            if prof["highway"] == 1:
                reasons.append("National Highway")
            reasons.append(f"{prof['pop_tier']} Pop. Density")
            reasons.append(f"{default_season} Season")

            predictions.append({
                "barangay": brgy,
                "latitude": lat,
                "longitude": lng,
                "landmark_reference": landmark,
                "total_incidents": raw_count,
                "top_incident_type": top_type,
                "risk_level": pred_label.lower(),
                "risk_label": f"{pred_label} Risk",
                "confidence": confidence,
                "probabilities": prob_map,
                "decision_factors": reasons,
            })

        tier_rank = {"high": 0, "moderate": 1, "low": 2}
        predictions.sort(key=lambda x: (tier_rank.get(x["risk_level"], 3), -x["total_incidents"]))

        importances = classifier.feature_importances_
        top_features = sorted(
            [
                {"feature": f, "importance": round(float(imp) * 100, 1)}
                for f, imp in zip(feature_names, importances)
                if imp > 0
            ],
            key=lambda x: -x["importance"],
        )[:6]

        rules_text = export_text(classifier, feature_names=feature_names, max_depth=3)

        return {
            "barangays": predictions,
            "top_features": top_features,
            "rules_summary": rules_text,
        }
    except HTTPException:
        raise
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(
            status_code=500,
            detail=f"Decision Tree error: {type(exc).__name__}: {exc}",
        )