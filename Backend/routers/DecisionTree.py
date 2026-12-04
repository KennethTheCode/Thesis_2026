import argparse
import os
from pathlib import Path
from typing import Any, Dict, Optional

import joblib
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder
from sklearn.tree import DecisionTreeClassifier, export_text

DEFAULT_CSV_PATH = "LEMS_Data_Cleaned_Resolved_5000-v2.csv"
DEFAULT_MODEL_PATH = "resq_binan_decision_tree.joblib"

CATEGORICAL_FEATURES = [
    "barangay",
    "Season",
    "Shift",
    "PopDensity_Tier",
    "LandUse_Type",
    "incident_type",
]

NUMERIC_FEATURES = [
    "month",
    "DayOfWeek",
    "IsWeekend",
    "Hour",
    "IsRushHour",
    "HasNationalHighway",
    "FloodProne_Zone",
    "latitude",
    "longitude",
    "Cell_Incident_Count",
]

ALL_FEATURES = CATEGORICAL_FEATURES + NUMERIC_FEATURES


def load_and_prepare_data(csv_path: str, target_col: str = "Risk_Level"):
    """Load the LEMS CSV and normalize column casing/types."""
    if not os.path.exists(csv_path):
        raise FileNotFoundError(f"CSV file not found: {csv_path}")

    df = pd.read_csv(csv_path)

    # Support case-insensitive column matching if user uploads a slightly varied CSV
    col_lookup = {c.lower(): c for c in df.columns}
    rename_map = {}
    for expected in ALL_FEATURES + [target_col]:
        if expected not in df.columns and expected.lower() in col_lookup:
            rename_map[col_lookup[expected.lower()]] = expected
    if rename_map:
        df = df.rename(columns=rename_map)

    missing = [c for c in ALL_FEATURES + [target_col] if c not in df.columns]
    if missing:
        raise ValueError(f"Missing required columns in CSV: {', '.join(missing)}")

    df = df.dropna(subset=[target_col]).copy()

    for col in CATEGORICAL_FEATURES:
        df[col] = df[col].fillna("Unknown").astype(str).str.strip()

    for col in NUMERIC_FEATURES:
        df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0)

    X = df[ALL_FEATURES]
    y = df[target_col].astype(str).str.strip()
    return df, X, y


def build_decision_tree_pipeline(
    max_depth: int = 8,
    min_samples_split: int = 10,
    min_samples_leaf: int = 5,
    criterion: str = "gini",
    random_state: int = 42,
) -> Pipeline:
    """Create a preprocessing + DecisionTreeClassifier pipeline."""
    preprocessor = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore"), CATEGORICAL_FEATURES),
            ("num", "passthrough", NUMERIC_FEATURES),
        ]
    )

    classifier = DecisionTreeClassifier(
        criterion=criterion,
        max_depth=max_depth,
        min_samples_split=min_samples_split,
        min_samples_leaf=min_samples_leaf,
        class_weight="balanced",
        random_state=random_state,
    )

    return Pipeline(
        steps=[
            ("preprocessor", preprocessor),
            ("classifier", classifier),
        ]
    )


def train_and_evaluate(
    csv_path: str = DEFAULT_CSV_PATH,
    model_output_path: str = DEFAULT_MODEL_PATH,
    target_col: str = "Risk_Level",
    max_depth: int = 8,
    print_rules: bool = True,
) -> Pipeline:
    """Train the Decision Tree, evaluate accuracy/CV, print top rules, and save model."""
    _, X, y = load_and_prepare_data(csv_path, target_col=target_col)

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.20, random_state=42, stratify=y
    )

    pipeline = build_decision_tree_pipeline(max_depth=max_depth)
    pipeline.fit(X_train, y_train)

    y_pred = pipeline.predict(X_test)
    acc = accuracy_score(y_test, y_pred)

    # 5-Fold Stratified Cross-Validation
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
    cv_scores = cross_val_score(pipeline, X, y, cv=cv, scoring="accuracy")

    print("=" * 64)
    print(f"ResQ:Biñan Decision Tree Classifier ({target_col})")
    print("=" * 64)
    print(f"Dataset Rows       : {len(X):,} (Train: {len(X_train):,}, Test: {len(X_test):,})")
    print(f"Test Accuracy      : {acc * 100:.2f}%")
    print(f"5-Fold CV Accuracy : {cv_scores.mean() * 100:.2f}% (+/- {cv_scores.std() * 100:.2f}%)")
    print("-" * 64)
    print("Classification Report:")
    print(classification_report(y_test, y_pred))

    labels = sorted(y.unique())
    cm = confusion_matrix(y_test, y_pred, labels=labels)
    cm_df = pd.DataFrame(cm, index=[f"Actual_{l}" for l in labels], columns=[f"Pred_{l}" for l in labels])
    print("Confusion Matrix:")
    print(cm_df)
    print("-" * 64)

    # Feature Importances
    ohe = pipeline.named_steps["preprocessor"].named_transformers_["cat"]
    feature_names = list(ohe.get_feature_names_out(CATEGORICAL_FEATURES)) + NUMERIC_FEATURES
    importances = pipeline.named_steps["classifier"].feature_importances_

    imp_df = (
        pd.DataFrame({"feature": feature_names, "importance": importances})
        .sort_values("importance", ascending=False)
        .head(10)
    )
    print("Top 10 Most Important Features:")
    for _, row in imp_df.iterrows():
        print(f"  {row['feature']:<38} {row['importance']:.4f}")

    if print_rules:
        print("-" * 64)
        print("Decision Tree Rules (Top 3 Levels):")
        tree_rules = export_text(
            pipeline.named_steps["classifier"],
            feature_names=feature_names,
            max_depth=3,
        )
        print(tree_rules)

    joblib.dump(
        {
            "pipeline": pipeline,
            "target_col": target_col,
            "features": ALL_FEATURES,
            "classes": labels,
        },
        model_output_path,
    )
    print(f"Saved trained Decision Tree model to: {Path(model_output_path).resolve()}")
    return pipeline


def predict_incident_risk(
    incident_data: Dict[str, Any],
    model_path: str = DEFAULT_MODEL_PATH,
    pipeline: Optional[Pipeline] = None,
) -> Dict[str, Any]:
    """Predict risk level and class probabilities for a new SOS or historical incident."""
    if pipeline is None:
        bundle = joblib.load(model_path)
        pipeline = bundle["pipeline"]

    row = {feat: incident_data.get(feat, 0) for feat in ALL_FEATURES}
    for cat in CATEGORICAL_FEATURES:
        row[cat] = str(incident_data.get(cat, "Unknown")).strip()

    input_df = pd.DataFrame([row])[ALL_FEATURES]
    predicted_label = pipeline.predict(input_df)[0]
    probabilities = pipeline.predict_proba(input_df)[0]
    classes = pipeline.named_steps["classifier"].classes_

    return {
        "predicted_risk_level": str(predicted_label),
        "probabilities": {
            str(cls): round(float(prob), 4) for cls, prob in zip(classes, probabilities)
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train and evaluate ResQ:Biñan Decision Tree model.")
    parser.add_argument("--csv", default=DEFAULT_CSV_PATH, help="Path to LEMS CSV dataset")
    parser.add_argument("--model", default=DEFAULT_MODEL_PATH, help="Output path for saved .joblib model")
    parser.add_argument(
        "--target",
        default="Risk_Level",
        choices=["Risk_Level", "incident_type"],
        help="Target column to classify (default: Risk_Level)",
    )
    parser.add_argument("--max-depth", type=int, default=8, help="Maximum depth of Decision Tree")
    args = parser.parse_args()

    trained_model = train_and_evaluate(
        csv_path=args.csv,
        model_output_path=args.model,
        target_col=args.target,
        max_depth=args.max_depth,
    )

    # Example live inference test (e.g., DROWNING in Malaban during Wet season rush hour)
    sample_sos = {
        "barangay": "Malaban",
        "Season": "Wet",
        "Shift": "Morning",
        "PopDensity_Tier": "High",
        "LandUse_Type": "Residential",
        "incident_type": "DROWNING",
        "month": 8,
        "DayOfWeek": 5,
        "IsWeekend": 1,
        "Hour": 7,
        "IsRushHour": 0,
        "HasNationalHighway": 0,
        "FloodProne_Zone": 1,
        "latitude": 14.348201,
        "longitude": 121.089379,
        "Cell_Incident_Count": 12,
    }
    prediction = predict_incident_risk(sample_sos, pipeline=trained_model)
    print("\nSample Live SOS Prediction:", prediction)