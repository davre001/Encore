"""In-app notifications API."""

from fastapi import APIRouter, Depends

from ..dependencies import get_user_id
from ..services import notifications as notifications_service

router = APIRouter()


@router.get("")
def list_notifications(user_id: str = Depends(get_user_id)) -> dict:
    return notifications_service.list_notifications(user_id)


@router.post("/read-all")
def mark_all_notifications_read(user_id: str = Depends(get_user_id)) -> dict:
    unread = notifications_service.mark_all_read(user_id)
    return {"ok": True, "unreadCount": unread}


@router.post("/{notification_id}/read")
def mark_notification_read(
    notification_id: str,
    user_id: str = Depends(get_user_id),
) -> dict:
    unread = notifications_service.mark_read(user_id, notification_id)
    return {"ok": True, "unreadCount": unread}


@router.delete("/{notification_id}")
def delete_notification(
    notification_id: str,
    user_id: str = Depends(get_user_id),
) -> dict:
    unread = notifications_service.delete_notification(user_id, notification_id)
    return {"ok": True, "unreadCount": unread}
